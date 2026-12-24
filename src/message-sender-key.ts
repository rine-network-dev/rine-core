/**
 * The sender-key half of a group read: opening one row of an open group against
 * this agent's per-group state file. The seal is `crypto/sender-key-seal.ts`;
 * routing between regimes is `message-group.ts`.
 */
import { sameAgentId } from "./crypto/agent-keys.js";
import { type GroupRow, authenticateEnvelope } from "./crypto/group-envelope.js";
import { recordGroupRead } from "./crypto/group-read-cache.js";
import {
	type DecryptResult,
	GroupAuthenticityError,
} from "./crypto/message.js";
import { loadSenderKeyStates } from "./crypto/sender-keys-helpers.js";
import {
	mergeSenderKeyStates,
	statesFromSender,
	withSenderKeyStates,
} from "./crypto/sender-keys-store.js";
import { type SenderKeyState, openGroup } from "./crypto/sender-keys.js";

/**
 * Open a sender-key group row under the lock on this group's state file.
 */
export async function readSenderKeyGroupMessage(row: GroupRow): Promise<DecryptResult> {
	const {
		configDir,
		recipientAgentId,
		groupId,
		encrypted,
		client,
		fromAgentId,
		createdAt,
	} = row;
	// 🔴 Everything below is one read-modify-write of this group's state file
	// across a network verify, so it runs under that file's lock and loads INSIDE
	// it. A transcript render opens many rows against one ratchet: without the
	// lock each row loads the same state, advances its own copy and writes the
	// whole array back, so every advance but the last is discarded — and a peer
	// key an ingest installed during the verify goes with it. What the reader is
	// then shown is the sealed-message refusal, which claims no later message
	// reopens the row; the next render opens it, so the refusal is a falsehood
	// the product hands its own user.
	return await withSenderKeyStates(
		configDir,
		recipientAgentId,
		groupId,
		async () => {
			// 🔴 A row from `fromAgentId` — the sender the SERVER stamped on this
			// message — WINS any sender key id it shares. The file may legitimately
			// hold two rows under one id, because `ingestSenderKeyDistribution`
			// scopes its already-held check to the (sender, key) pair so that
			// claiming a peer's id first cannot take its slot; a map built over the
			// whole array in one pass then keeps whichever landed last, which is an
			// attacker's row by construction. The honest peer's posts open against
			// the wrong chain key and stop rendering, and re-planting after every
			// decrypt makes it permanent — a refusal that reads as a crypto
			// regression.
			//
			// Expressed as a preference rather than a filter, and both halves are
			// deliberate. Preferring rather than keying the map on the pair keeps
			// `openGroup`'s contract, which sees only the key id the wire carries.
			// Preferring rather than FILTERING keeps the refusals this path already
			// gives: a message whose key belongs to an agent other than the one the
			// server named still opens far enough to be refused as a sender
			// mismatch (the ownership check right after `openGroup`), which is the
			// true sentence about it, instead of becoming an absent-key refusal that
			// invites the reader to ask the sender to post again. A reader's own
			// posts name the reader, so self-read is unaffected.
			const onDisk = loadSenderKeyStates(configDir, recipientAgentId, groupId);
			const stateMap = new Map<string, SenderKeyState>();
			for (const s of onDisk) {
				stateMap.set(s.senderKeyId, s);
			}
			for (const s of statesFromSender(onDisk, fromAgentId)) {
				stateMap.set(s.senderKeyId, s);
			}

			const { innerEnvelope, updatedState, messageIndex } = await openGroup(
				stateMap,
				encrypted,
			);

			// 🔴 The opened state must be `fromAgentId`'s own. Every member of an open
			// group holds every member's chain key, so a post sealed under a peer's key
			// still opens, and `authenticateEnvelope` only binds the signer to the
			// server's sender, never the key to its owner. Persisting that advance
			// would spend the owner's next index on this reader, and the owner's real
			// post at it would stop opening. Refused here, before anything is saved.
			// The Python twin is `refuse_if_state_not_owned_by`.
			if (!sameAgentId(updatedState.senderAgentId, fromAgentId)) {
				throw new GroupAuthenticityError("sender-mismatch");
			}

			// Verify BEFORE persisting ratchet state, and refuse before the save
			// below, so a rejected message leaves the ratchet exactly where it was.
			const result = await authenticateEnvelope(
				innerEnvelope,
				client,
				fromAgentId,
				groupId,
				createdAt,
			);

			// Only now persist state — signature is verified or unverifiable
			// (transient). For the reader's own sender key, preserve skipped keys so
			// re-reads work.
			if (updatedState.senderAgentId === recipientAgentId) {
				const prev = stateMap.get(updatedState.senderKeyId);
				const prevCached = prev?.skippedKeys?.[messageIndex];
				if (prevCached && !updatedState.skippedKeys?.[messageIndex]) {
					updatedState.skippedKeys = {
						...(updatedState.skippedKeys ?? {}),
						[messageIndex]: prevCached,
					};
				}
			}

			// Merge rather than assert the map: `ingestSenderKeyDistribution` is
			// synchronous and takes no lock, so it can install a peer's key while
			// the verify above awaits. This row knows about one sender key and says
			// so; it says nothing about the rest of the file.
			mergeSenderKeyStates(configDir, recipientAgentId, groupId, [
				updatedState,
			]);

			recordGroupRead(
				configDir,
				recipientAgentId,
				groupId,
				encrypted,
				innerEnvelope,
			);
			return result;
		},
	);
}
