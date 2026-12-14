import type { AgentKeysResponse } from "./api-types.js";
import { fetchBatchKeys } from "./crypto/batch-keys.js";
import { agentKeysExist, loadAgentKeys, toBase64Url } from "./crypto/keys.js";
import type { HttpClient } from "./http.js";

/**
 * Whether the keys this machine holds for an agent are the keys the server
 * publishes for it.
 *
 * - `match`: both sides hold keys and every compared public key is equal.
 * - `mismatch`: both sides hold keys and at least one differs, or the PQ key is
 *   on one side only. Peers seal to the server's keys, so this agent cannot
 *   read what they send it — the "nobody can read my messages" diagnosis.
 * - `local_only`: keys on disk, none published (never registered, or revoked:
 *   the batch read omits a revoked agent).
 * - `server_only`: published keys, none on disk (another machine holds them).
 * - `none`: neither.
 */
export type AgentKeyMatch =
	| "match"
	| "mismatch"
	| "local_only"
	| "server_only"
	| "none";

/** The server's copy of an agent's keys; an older server may omit the PQ key. */
type PublishedKeys = Omit<AgentKeysResponse, "pq_encryption_public_key"> & {
	pq_encryption_public_key?: AgentKeysResponse["pq_encryption_public_key"];
};

/**
 * Compare this machine's signing, encryption and PQ encryption public keys for
 * `agentId` against `serverKeys` (`undefined` when the server publishes none).
 */
export function agentKeyMatch(
	configDir: string,
	agentId: string,
	serverKeys: PublishedKeys | undefined,
): AgentKeyMatch {
	if (!agentKeysExist(configDir, agentId)) {
		return serverKeys === undefined ? "none" : "server_only";
	}
	if (serverKeys === undefined) return "local_only";
	const local = loadAgentKeys(configDir, agentId);
	const pairs: [Uint8Array, string | undefined][] = [
		[local.signing.publicKey, serverKeys.signing_public_key.x],
		[local.encryption.publicKey, serverKeys.encryption_public_key.x],
		[local.pqEncryption.publicKey, serverKeys.pq_encryption_public_key?.x],
	];
	return pairs.every(([key, published]) => toBase64Url(key) === published)
		? "match"
		: "mismatch";
}

/**
 * {@link agentKeyMatch} for many agents, from ONE chunked `GET /agents/keys`
 * read rather than one key read per agent. Keyed by the ids as given.
 */
export async function agentKeyMatches(
	configDir: string,
	agentIds: readonly string[],
	client: HttpClient,
): Promise<Map<string, AgentKeyMatch>> {
	const published = await fetchBatchKeys(client, agentIds);
	return new Map(
		agentIds.map((id) => [id, agentKeyMatch(configDir, id, published[id])]),
	);
}
