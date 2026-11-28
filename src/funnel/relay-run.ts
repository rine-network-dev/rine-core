// The relay's reconnect loop: cert, tunnel, listener, per-request handler. Each
// (re)connect runs four steps IN ORDER: (1) cert provision/renew →
// (2) control WS + mux tunnel → (3) local TLS-terminating listener →
// (4) per-request verify/encrypt/post (the relay adapter). The loop touches no
// process state: the caller owns the signal that stops it, the sink for its
// events and every network seam (see relay-run-types.ts).

import { settleOrAbort } from "../timing.js";
import { IdempotencyStore } from "./idempotency-store.js";
import { handleWebhookRequest } from "./relay-adapter.js";
import type { WebhookRequest } from "./relay-adapter.js";
import { RelayFatalError, requireRelaySecret } from "./relay-errors.js";
import { relayCert } from "./relay-run-cert.js";
import { HookDeletedError, resolveHook } from "./relay-run-hook.js";
import {
	RelayFailure,
	exitRevoked,
	reconnectAfterError,
	settleFailure,
	waitForClose,
} from "./relay-run-reconnect.js";
import { prepareTier } from "./relay-run-tier.js";
import type {
	RelayEvent,
	RelayRunDeps,
	RelayRunResult,
} from "./relay-run-types.js";

/** The sink as an observer: a throw or a rejection is discarded, so it cannot steer the relay. */
function observer(sink: RelayRunDeps["onEvent"]): (event: RelayEvent) => void {
	return (event) => {
		try {
			Promise.resolve(sink(event)).catch(() => {});
		} catch {
			// discarded: the sink's own failure
		}
	};
}

/**
 * Run the relay until `deps.signal` aborts (resolves `{reason: "stopped"}`) or the binding is
 * revoked (resolves `{reason: "revoked"}`): the broker rejects it, or the server's hook list
 * answers without a hook the relay was serving. A refusal that
 * retrying cannot change (an unknown tier, an empty secret, an untrusted control
 * URL or hostname) throws a `RelayFatalError`; an empty secret throws before any
 * socket opens.
 */
export async function runRelay(deps: RelayRunDeps): Promise<RelayRunResult> {
	const { configDir, agentId, client, hookName, port, mintToken, seams } = deps;
	// Fail closed on an empty HMAC secret: never open the listener.
	const secret = requireRelaySecret(deps.secret, hookName);
	const signal = deps.signal ?? new AbortController().signal;
	const onEvent = observer(deps.onEvent);
	// A wait ends the moment the signal fires, even when the seam's sleep ignores it.
	const wait = (ms: number) => settleOrAbort(seams.sleep(ms, signal), signal);

	let backoff = 1;
	let attempt = 0;
	let paused = false; // while the agent is held, the cached token predates the hold
	let hookSeen = false; // once served, a hook missing from the server's list was deleted
	const cert = relayCert({
		configDir,
		agentId,
		client,
		options: { staging: deps.staging },
		seams: seams.cert,
		onEvent,
		signal,
	});
	// One replay-de-dup store for the whole relay process, kept across reconnects so a tunnel
	// flap can't re-admit a captured signed delivery. HMAC verify stays the authenticator; this
	// only drops a post-verify duplicate so it can't mint a second rine.v1.webhook.
	const idempotency = new IdempotencyStore();
	// One abort listener for the whole relay, not one per connection: it stops
	// the loop and closes whichever tunnel is open.
	let stopConnection: (() => void) | undefined;
	const onAbort = () => {
		cert.stop();
		stopConnection?.();
	};
	signal.addEventListener("abort", onAbort, { once: true });
	const setStop = (stop: (() => void) | undefined) => {
		stopConnection = stop;
	};

	try {
		while (!signal.aborted) {
			attempt++;
			let listener: { close(): void } | undefined;
			try {
				// Resolve the SERVER-allocated hook row: its `hostname` is the source of truth
				// for the cert CN/SAN and the BIND, `control_ws_url` the broker endpoint used
				// VERBATIM, `termination` the tier. A failed lookup throws → backoff-reconnect.
				const hook = await resolveHook(client, agentId, hookName, hookSeen);
				hookSeen = true;
				const { hostname, control_ws_url: controlWsUrl } = hook;

				// (4) The per-request handler is IDENTICAL across tiers:
				// HMAC-verify the RAW body → fetch keys → encrypt `hpke-hybrid-v2` → self-send
				// `rine.v1.webhook`. Only HOW the request bytes arrive differs (local TLS
				// terminate for zero-trust; broker-forwarded plaintext for shared-edge).
				const onRequest = (req: WebhookRequest) =>
					handleWebhookRequest(
						{
							configDir,
							agentId,
							hookName,
							secret,
							client,
							idempotency,
							emitLifecycle: (event) => onEvent({ type: "request", event }),
						},
						req,
					);

				const tier = await prepareTier(agentId, hook, onRequest, cert, seams, onEvent);

				// Mint the BIND Bearer HERE — AFTER any cold cert issuance, immediately
				// before the upgrade. A cold/renewal issuance can block for the grace
				// delay + poll (~3 min); a token fetched before it could expire (cache
				// floor is 60s) and the broker would NAK the BIND — or worse, revoke.
				const token = await mintToken({ force: paused });

				// (2) Control WS + mux tunnel. Bearer at the upgrade; the
				// backend validates the full org→agent→hostname chain.
				const tunnel = await seams.connectTunnel({
					controlWsUrl,
					token,
					agentId,
					hostname,
					openLocalPipe: tier.openLocalPipe,
				});
				onEvent({ type: "lifecycle", data: { state: "tunnel_connected" } });

				await tier.listen(port, (live) => {
					listener = live;
				});
				backoff = 1; // a clean re-establish resets the backoff and the pause
				paused = false;

				const close = await waitForClose(tunnel, () => signal.aborted, setStop);
				stopConnection = undefined;
				tunnel.close();
				listener?.close();
				if (signal.aborted) break;

				// WS dropped with no stop signal → reconnect. An orderly
				// broker close (1000/1001/bare drop) reconnects IMMEDIATELY with backoff
				// reset to 1; an abnormal close gets the jittered
				// backoff so a flapping broker can't be hammered.
				if (close?.clean !== false) {
					onEvent({
						type: "lifecycle",
						data: {
							state: "tunnel_reconnecting",
							attempt: attempt + 1,
							backoff_ms: 0,
							reason: "server_close",
						},
					});
					backoff = 1;
				} else {
					backoff = await reconnectAfterError(onEvent, wait, attempt, backoff);
				}
			} catch (err) {
				listener?.close();
				if (signal.aborted) break;
				if (err instanceof HookDeletedError) return exitRevoked(cert, onEvent);
				if (err instanceof RelayFatalError) {
					// A refusal retrying cannot change (an unknown tier from a newer
					// backend, an untrusted control URL or hostname): fail LOUD and FATAL,
					// never backoff-retry it.
					cert.stop();
					throw err;
				}
				const failure = await settleFailure(err, mintToken, onEvent, wait);
				if (failure === RelayFailure.Paused) {
					paused = true;
					continue;
				}
				if (failure === RelayFailure.Revoked) return exitRevoked(cert, onEvent);
				backoff = await reconnectAfterError(
					onEvent,
					wait,
					attempt,
					backoff,
					err,
				);
			}
		}
		cert.stop();
		onEvent({
			type: "lifecycle",
			data: { state: "stopped", reason: "signal" },
		});
		return { reason: "stopped" };
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}
