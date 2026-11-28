// The per-agent funnel label, derived from the agent's UUID: the port of the
// server's `rine.api.funnel_naming.agent_label`. The relay does not use it to
// build a hostname (the server's hostname is used verbatim); it uses it to check
// that the hostname the server returned belongs to the agent the relay acts as.

import { funnelAgentId } from "./hook-key-store.js";

/** Crockford base32, lowercase (no i, l, o, u). */
const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";

const LABEL_LENGTH = 26;

/**
 * Crockford base32 of the 16 UUID bytes, big-endian: always 26 characters from
 * `[0-9a-z]` (128 bits pack into 25 groups of 5 plus a final group of 3).
 *
 * @throws {TypeError} `agentId` is not a UUID.
 */
export function agentLabelFor(agentId: string): string {
	let n = BigInt(`0x${funnelAgentId(agentId).replaceAll("-", "")}`);
	let label = "";
	for (let i = 0; i < LABEL_LENGTH; i++) {
		label = CROCKFORD[Number(n & 31n)] + label;
		n >>= 5n;
	}
	return label;
}
