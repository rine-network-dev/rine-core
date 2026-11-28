// The contract between `runRelay` and the surface that hosts it (the CLI's
// `rine relay`, the SDK's `funnel.serve`). The relay performs no IO of its own
// at the process edge: the caller supplies the abort signal that stops it, the
// sink that receives its events, the token mint, and every network seam.

import type { HttpClient } from "../http.js";
import type { buildIssueCertDeps } from "./acme.js";
import type { loadMeta } from "./cert-cache.js";
import type { renewalDueWithJitter } from "./backoff.js";
import type { ensureCert } from "./cert.js";
import type { startTlsListener } from "./tls-listener.js";
import type { connectTunnel } from "./tunnel.js";

/**
 * The relay's lifecycle states. Each names a state and NEVER carries a request
 * body, key material or the hook secret.
 */
export type RelayLifecycle =
	| { state: "cert_ready"; hostname: string }
	| { state: "shared_edge_ready"; hostname: string }
	| { state: "listener_ready"; port: number }
	| { state: "dns_a_missing"; hostname: string }
	| { state: "cert_renewed"; handle: string }
	| { state: "cert_renew_error"; handle: string; reason: string }
	| { state: "tunnel_connected" }
	| {
			state: "tunnel_reconnecting";
			attempt: number;
			backoff_ms: number;
			reason: "error" | "server_close";
	  }
	| { state: "tunnel_paused"; message: string }
	| { state: "tunnel_revoked" }
	| { state: "stopped"; reason: "signal" };

export type RelayEvent =
	| { type: "lifecycle"; data: RelayLifecycle }
	/** A per-request event from the relay adapter (verify outcome, ids and counters; never a body). */
	| { type: "request"; event: Record<string, unknown> }
	/** The error behind a reconnect, for a verbose log. */
	| { type: "reconnect_error"; attempt: number; error: unknown };

/** The cert machinery the zero-trust tier needs. */
export interface RelayCertSeams {
	buildIssueCertDeps: typeof buildIssueCertDeps;
	ensureCert: typeof ensureCert;
	loadMeta: typeof loadMeta;
	renewalDueWithJitter: typeof renewalDueWithJitter;
}

/**
 * Every network or clock seam, passed in by the caller. The relay imports none
 * of them itself, so a host that mocks or wraps one controls what the relay can
 * reach.
 */
export interface RelaySeams {
	connectTunnel: typeof connectTunnel;
	startTlsListener: typeof startTlsListener;
	cert: RelayCertSeams;
	resolve4(hostname: string): Promise<string[]>;
	/**
	 * Resolves after `ms`. Given `signal`, it should resolve as soon as that aborts
	 * and clear its timer; `runRelay` stops waiting at the abort either way.
	 */
	sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export interface RelayRunDeps {
	configDir: string;
	agentId: string;
	client: HttpClient;
	hookName: string;
	/** Local TLS listener port; `0` lets the OS pick one. */
	port: number;
	/** The HMAC secret that verifies inbound requests. Missing or empty is refused. */
	secret?: string;
	/** Use the Let's Encrypt staging CA. */
	staging?: boolean;
	/**
	 * Aborting stops the relay: it ends any backoff, pause or certificate issuance
	 * at once, closes the open tunnel and listener and resolves. Omitted, the relay
	 * runs until the broker revokes the binding.
	 */
	signal?: AbortSignal;
	/**
	 * Receives every event. An observer only: `runRelay` discards a throw and a
	 * rejection, so the sink cannot change the relay's control flow.
	 */
	onEvent(event: RelayEvent): void | Promise<void>;
	/** Mint the bearer for a tunnel bind; `force` bypasses the token cache. */
	mintToken(opts: { force: boolean }): Promise<string>;
	seams: RelaySeams;
}

/** Why `runRelay` returned: the caller aborted it, or the binding was revoked. */
export interface RelayRunResult {
	reason: "stopped" | "revoked";
}
