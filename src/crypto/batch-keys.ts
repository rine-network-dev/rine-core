import type { AgentKeysResponse, BatchKeysResponse } from "../api-types.js";
import type { HttpClient } from "../http.js";
import { type VerifiedAgentKeys, verifyKeyChain } from "./key-chain.js";
import { pinsFor } from "./key-pins.js";

/**
 * Ids one `GET /agents/keys` accepts. The server refuses 201 in a single call
 * ("Maximum 200 IDs per request"), so anything past 200 members has to be
 * fetched in chunks — asking for all of them at once made a group send fail
 * outright at 201 members, before a single distribution was attempted.
 *
 * Both readers of that route chunk on it: {@link fetchBatchKeys} below (behind
 * `fetchVerifiedBatchKeys` and `agentKeyMatch`), and the sender-key
 * distribution's own per-chunk-tolerant fetch in `sender-key-ops.ts`. It is not the batch claim's cap (`MLS_CLAIM_AGENTS_MAX`),
 * which bounds a different route and equals this one only by coincidence.
 */
export const BATCH_KEYS_MAX_IDS = 200;

/**
 * The published keys `GET /agents/keys` returns for `agentIds`, read in chunks of
 * {@link BATCH_KEYS_MAX_IDS}, as the server sent them: unverified. An agent the
 * server omits (revoked, or gone) is absent. Consumers that USE a key verify it
 * ({@link verifyBatchKeys}); one that only compares it against local keys
 * (`agentKeyMatch`) reads it raw, because a key that fails the chain is still
 * the key the server is publishing.
 */
export async function fetchBatchKeys(
	client: HttpClient,
	agentIds: readonly string[],
	extraHeaders?: Record<string, string>,
): Promise<Record<string, AgentKeysResponse>> {
	const keys: Record<string, AgentKeysResponse> = {};
	for (let i = 0; i < agentIds.length; i += BATCH_KEYS_MAX_IDS) {
		const chunk = agentIds.slice(i, i + BATCH_KEYS_MAX_IDS);
		const batch = (await client.get(
			"/agents/keys",
			{ ids: chunk.join(",") },
			extraHeaders,
		)) as BatchKeysResponse;
		Object.assign(keys, batch.keys);
	}
	return keys;
}

/**
 * Chain-verify every entry of a batch `GET /agents/keys` response (every
 * consumer verifies, no fallback). An entry that fails the chain or a pin is
 * dropped, so its agent reads as one that published no keys; the batch is
 * server-supplied, so a failure here is a refusal to use that key and never an
 * error for the rest of the batch.
 */
export function verifyBatchKeys(
	client: object,
	keys: Record<string, AgentKeysResponse> | undefined,
): Map<string, VerifiedAgentKeys> {
	const pins = pinsFor(client);
	const verified = new Map<string, VerifiedAgentKeys>();
	for (const [agentId, response] of Object.entries(keys ?? {})) {
		try {
			verified.set(agentId, verifyKeyChain(response, { agentId }, pins));
		} catch {
			// Dropped: an entry that does not verify is never used.
		}
	}
	return verified;
}
