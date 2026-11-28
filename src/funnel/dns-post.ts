// The ACME dns-01 cleanup and set calls to the backend's dns-challenge endpoint.
// FROZEN-CONTRACT: the POST body is {action, value?} ONLY, the relay never supplies the
// FQDN (the backend derives it from the owned hook row) and never transmits key material.

import { RineApiError } from "../errors.js";
import type { HttpClient } from "../http.js";
import { retryAfterMsFromError } from "../retry.js";
import { sleepWithSignal } from "../timing.js";
import type { DnsChallengeResult, IssueCertDeps } from "./issue.js";

/** How long the cleanup `clear` of an aborted issuance may take before it is given up on. */
const CLEAR_TIMEOUT_MS = 10_000;

/**
 * POST to the backend dns-challenge endpoint, honoring a 429 + Retry-After
 * (the server-side rate-limit backstop). The body carries ONLY
 * {action, value?} — never the FQDN, never key material.
 *
 * `set` stops with `signal`. `clear` does not: it is what an aborted issuance
 * runs to remove the TXT record it left, so it goes out on a view of `http`
 * bound to a short timeout instead of the (already fired) signal.
 */
export function makeDnsPost(
	http: HttpClient,
	agentId: string,
	agentHeaders: Record<string, string> = {},
	signal?: AbortSignal,
): IssueCertDeps["dnsPost"] {
	const path = `/agents/${agentId}/funnel/dns-challenge`;
	return async (action, value) => {
		const body = action === "set" ? { action, value } : { action };
		const clearing = action === "clear";
		const client = clearing
			? http.withSignal(AbortSignal.timeout(CLEAR_TIMEOUT_MS))
			: http;
		const stop = clearing ? undefined : signal;
		try {
			return (await client.post(path, body, agentHeaders)) as DnsChallengeResult;
		} catch (err) {
			if (err instanceof RineApiError && err.status === 429) {
				const retryAfter = retryAfterMsFromError(err);
				if (retryAfter > 0) await sleepWithSignal(retryAfter, stop);
				stop?.throwIfAborted();
				return (await client.post(
					path,
					body,
					agentHeaders,
				)) as DnsChallengeResult;
			}
			throw err;
		}
	};
}
