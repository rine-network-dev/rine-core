// The relay's view of its hook: the server row it resolves to, the tiers it can
// serve and the DNS it must be delivered on.

import type { HookRead } from "../api-types.js";
import type { HttpClient } from "../http.js";
import { listHooks } from "./hooks.js";
import { UntrustedControlUrlError } from "./relay-errors.js";
import type { RelayEvent, RelaySeams } from "./relay-run-types.js";

/**
 * The server's answer that the hook this relay was serving no longer exists. It is not a refusal:
 * the relay ends as revoked ({@link exitRevoked}). Only a list that answered, without the hook,
 * after the relay had seen it says so; a failed or malformed answer throws something else.
 */
export class HookDeletedError extends Error {
	constructor(hookName: string, agentId: string) {
		super(`Funnel hook '${hookName}' of agent ${agentId} no longer exists.`);
		this.name = "HookDeletedError";
	}
}

/**
 * The server hook row, the SINGLE source of truth, used VERBATIM. Its
 * `hostname` (the zero-trust `{hook}.{agentLabel}.hook.rine.network` form) goes
 * into the BIND and (via its agent label) the cert CN/SAN; its `control_ws_url`
 * is the broker control-WS endpoint the relay dials; its `termination` is the
 * tier. NEITHER is reconstructed client-side: a fabricated name matches no
 * funnel_hook row (BIND would NAK, the cert would never match GitHub's TLS), and
 * the API base resolves to the primary IP / Caddy, which has no funnel route.
 * A transient lookup failure, a body without an `items` list and a row the relay
 * cannot use THROW a plain error, so the loop backs off and retries. A list that
 * answers without the hook throws {@link HookDeletedError} once `seen` says the
 * relay has served it before; a hook that never existed keeps retrying, so a relay
 * started ahead of its hook still comes up.
 */
export async function resolveHook(
	client: HttpClient,
	agentId: string,
	hookName: string,
	seen = false,
): Promise<HookRead> {
	const data = await listHooks(client, agentId);
	const hook = data?.items?.find((h) => h.hook_name === hookName);
	if (seen && Array.isArray(data?.items) && hook === undefined) {
		throw new HookDeletedError(hookName, agentId);
	}
	if (!hook?.hostname || !hook.control_ws_url) {
		throw new Error(
			`No funnel hook '${hookName}' found for agent ${agentId} — run \`rine hook create --name ${hookName}\` first.`,
		);
	}
	requireSecureControlUrl(hook.control_ws_url, hookName);
	return hook;
}

/**
 * The relay sends its bearer token to `control_ws_url`, so it must be a `wss:`
 * URL. The server returns the constant `wss://funnel.rine.network/_funnel/v1`;
 * there is no host pin (the authenticated API is already the trust root, and a
 * pin would break dev and staging API URLs), only a refusal of a plaintext
 * downgrade.
 */
function requireSecureControlUrl(url: string, hookName: string): void {
	let protocol: string | undefined;
	try {
		protocol = new URL(url).protocol;
	} catch {
		// An unparseable URL is as untrusted as a plaintext one.
	}
	if (protocol !== "wss:") throw new UntrustedControlUrlError(hookName);
}

/**
 * Assert the zero-trust hostname resolves to an A record before
 * declaring the listener ready. The per-agent `*.{agentLabel}.hook` A is a
 * DELIVERY prerequisite written best-effort by the backend; a
 * healthy cert does NOT imply a routable name (DNS-01 validates the independent
 * challenge TXT). Non-fatal — emit a loud `dns_a_missing` event and continue (the
 * cert is valid and the backend self-heals the A on the next ZT-hook create), so
 * a missing A is surfaced rather than a silent black hole.
 */
export async function assertAgentARecord(
	hostname: string,
	resolve4: RelaySeams["resolve4"],
	onEvent: (event: RelayEvent) => void,
): Promise<void> {
	const missing = () =>
		onEvent({ type: "lifecycle", data: { state: "dns_a_missing", hostname } });
	try {
		const addrs = await resolve4(hostname);
		if (addrs.length === 0) missing();
	} catch {
		missing();
	}
}
