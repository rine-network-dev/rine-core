/**
 * Opening a group message: the one public decrypt that routes a group row to
 * whichever regime sealed it. The sender-key seal is `crypto/sender-key-seal.ts`
 * and its read `message-sender-key.ts`; the MLS seal and read are `message-mls.ts`.
 */
import { type GroupRow, authenticateEnvelope } from "./crypto/group-envelope.js";
import { lookupGroupRead } from "./crypto/group-read-cache.js";
import { fromBase64Url } from "./crypto/keys.js";
import type { DecryptResult } from "./crypto/message.js";
import { assertNoMlsDowngrade } from "./crypto/mls-downgrade.js";
import { VERSION_MLS } from "./crypto/mls.js";
import { senderKeysRetired } from "./crypto/sender-keys-helpers.js";
import type { HttpClient } from "./http.js";
import { readMlsGroupMessage } from "./message-mls.js";
import { readSenderKeyGroupMessage } from "./message-sender-key.js";

/**
 * Open a group ciphertext (sender-key or MLS) and refuse anything inauthentic.
 *
 * `fromAgentId` is the row's server-authenticated `from_agent_id`, checked against
 * the envelope's own claim of authorship. Unlike the 1:1 path this one throws
 * rather than degrades, so a group transcript can never hold content attributed
 * to an agent that did not sign it.
 *
 * `createdAt` is the row's server `created_at`; a signature under a sender key
 * generation since rotated away verifies only for a row stamped before the
 * rotation, and without it such a message is refused.
 */
export async function decryptGroupMessage(
	configDir: string,
	recipientAgentId: string,
	groupId: string,
	encryptedPayloadB64: string,
	client: HttpClient,
	fromAgentId: string,
	createdAt?: string,
): Promise<DecryptResult> {
	const encrypted = fromBase64Url(encryptedPayloadB64);
	const isMls = encrypted[0] === VERSION_MLS;
	// A sender-key row IS the server saying this group is not MLS, so the guard
	// takes `false` for that claim. Holding local MLS state contradicts it, and
	// the contradiction is refused before the ratchet is touched — and before the
	// cache below is consulted, so a replay cannot answer a row the guard would
	// have refused. Holding none is not evidence of anything: a billboard group, a
	// member whose Welcome has not landed and a fresh install all hold none, and
	// all decrypt below.
	if (!isMls) {
		assertNoMlsDowngrade(configDir, recipientAgentId, groupId, false);
	}

	// A row this agent has already opened is answered from its own read cache.
	// Both regimes spend a one-time key at the first decrypt, so without this the
	// second read of an inbox entry is an error about a key that is simply gone.
	// The envelope is re-verified below exactly as a first read is.
	//
	// 🔴 A retirement marker closes the cache with everything else. A
	// leave already deletes it, so this is the case where the two disagree: a
	// message opened while the marker was absent must stop opening when it is
	// back, or the marker would be a thing that cannot be re-armed.
	const replayed = senderKeysRetired(configDir, recipientAgentId, groupId)
		? null
		: lookupGroupRead(configDir, recipientAgentId, groupId, encrypted);
	if (replayed !== null) {
		return await authenticateEnvelope(
			replayed,
			client,
			fromAgentId,
			groupId,
			createdAt,
		);
	}

	const row: GroupRow = {
		configDir,
		recipientAgentId,
		groupId,
		encrypted,
		client,
		fromAgentId,
		createdAt,
	};
	return isMls
		? await readMlsGroupMessage(row)
		: await readSenderKeyGroupMessage(row);
}
