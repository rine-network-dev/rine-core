// How a hook's request bytes reach the relay, decided once per connect by its tier.

import type { HookRead } from "../api-types.js";
import { agentLabelFor } from "./agent-label.js";
import { agentLabel } from "./csr.js";
import { makeEdgePipeFactory } from "./edge-pipe.js";
import type { LocalPipe } from "./mux-client.js";
import type { Frame } from "./mux-codec.js";
import type { RelayResult, WebhookRequest } from "./relay-adapter.js";
import type { RelayCert } from "./relay-run-cert.js";
import {
	HookHostnameMismatchError,
	UnsupportedTierError,
} from "./relay-errors.js";
import { assertAgentARecord } from "./relay-run-hook.js";
import type { RelayEvent, RelaySeams } from "./relay-run-types.js";

export interface TierSetup {
	/** The factory the tunnel calls for each OPEN frame. */
	readonly openLocalPipe: (frame: Frame) => LocalPipe;
	/**
	 * Start the local listener once the tunnel is up; shared-edge has none. The
	 * handle reaches `onListening` as soon as the port is bound, before the
	 * steps that follow, so a later failure leaves the caller able to close it.
	 */
	listen(
		port: number,
		onListening: (listener: { close(): void }) => void,
	): Promise<void>;
}

/**
 * Branch ONCE on the tier, BEFORE any label/FQDN derivation: the zero-trust
 * agentLabel deriver hard-codes `.hook.rine.network`, so a shared-edge `.edge`
 * host must never reach it. Zero-trust defers its TLS listener to AFTER the
 * tunnel connects (the lazy `ref` holder — orchestration order:
 * cert→tunnel→listener, safe because no OPEN arrives before the holder is
 * populated); shared-edge has no listener, so its `openLocalPipe` factory is
 * ready immediately.
 */
export async function prepareTier(
	agentId: string,
	hook: HookRead,
	onRequest: (req: WebhookRequest) => Promise<RelayResult>,
	cert: RelayCert,
	seams: Pick<RelaySeams, "startTlsListener" | "resolve4">,
	onEvent: (event: RelayEvent) => void,
): Promise<TierSetup> {
	const { hostname } = hook;
	if (hook.termination === "shared_edge") {
		// Shared-edge: the BROKER terminates the external TLS and forwards the
		// DECRYPTED request down the mux. The relay runs NO local TLS listener
		// and issues NO cert — it just parses the forwarded plaintext, runs the
		// SAME adapter, and synthesizes the 204/400/500 (edge-pipe). The trust
		// boundary at REST is unchanged (HMAC + `hpke-hybrid-v2` stay relay-side).
		cert.release();
		const openLocalPipe = makeEdgePipeFactory({ onRequest });
		onEvent({
			type: "lifecycle",
			data: { state: "shared_edge_ready", hostname },
		});
		return { openLocalPipe, listen: async () => {} };
	}
	if (hook.termination !== "zero_trust") {
		// An unknown tier from a newer backend — fail LOUD + FATAL rather than
		// wire a path this build cannot serve.
		throw new UnsupportedTierError(hook.termination);
	}
	// Zero-trust: the cert handle is the per-agent label — the second-to-last
	// DNS label before `.hook.rine.network`. One shared `*.{agentLabel}.hook`
	// wildcard covers every hook of the agent, so every hook-relay of that agent
	// keys the SAME cert cache. The label names a directory under the cache, so it
	// must be the one this agent's UUID derives: the server's word alone never
	// decides a path or a cert subject. (1) Cert provision/renew.
	const label = agentLabel(hostname);
	if (label !== agentLabelFor(agentId)) {
		throw new HookHostnameMismatchError(hook.hook_name, agentId);
	}
	const ztCert = await cert.ensure(label);
	onEvent({ type: "lifecycle", data: { state: "cert_ready", hostname } });
	const ref: { live?: { openLocalPipe(frame: Frame): LocalPipe } } = {};
	return {
		openLocalPipe: (frame: Frame) => {
			if (!ref.live) throw new Error("listener not ready");
			return ref.live.openLocalPipe(frame);
		},
		async listen(port, onListening) {
			// (3) Local TLS-terminating listener — terminates the GitHub TLS that
			// was shoveled raw down the mux; (4) per-request verify→encrypt→post.
			const live = await seams.startTlsListener({
				port,
				certPem: ztCert.certPem,
				keyPem: ztCert.keyPem,
				onRequest,
			});
			ref.live = live;
			onListening(live);
			// The per-agent `*.{agentLabel}.hook` A record is a DELIVERY
			// prerequisite, NOT a cert-validation one (DNS-01 validates the
			// independent challenge TXT), so a healthy cert can still be
			// undeliverable if the backend's best-effort A write failed. Surface it
			// LOUDLY (non-fatal: the backend self-heals the A on the next ZT-hook
			// create). The shared-edge `.edge` host resolves via the server-managed
			// static `*.edge` A, so there is no per-agent A to assert there.
			await assertAgentARecord(hostname, seams.resolve4, onEvent);
			onEvent({
				type: "lifecycle",
				data: { state: "listener_ready", port: live.port },
			});
			// Arm the standing renewal re-check so a long-connected relay actually
			// renews. Shared-edge holds no cert, so it skips this.
			cert.startRenewalTimer();
		},
	};
}
