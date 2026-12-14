// Rotation: when a seat left or lost its key, any member that holds the ring starts the next epoch.
// The POST carries only the new epoch's commitment, the rotator's signature and its own envelope;
// every other seat becomes pending and `fillPendingEnvelopes` serves it.
import { toBase64Url } from "../crypto/keys.js";
import { getSpaceKeys, postEpoch } from "./space-api.js";
import { StaleEpochError } from "./space-api-errors.js";
import type { OwnEnvelopeBody, SpaceKeysRead } from "./space-api-types.js";
import { type EnvelopeContents, sealEnvelope } from "./space-envelope.js";
import { keyCommitment, signEpoch } from "./space-keys.js";
import { pathKeyCommitment } from "./space-path-commit.js";
import { loadRing, newestEpochOf } from "./space-ring-open.js";
import {
	type RingContext,
	type RingSelf,
	ringContents,
	ringToRecord,
	withEpochs,
} from "./space-ring.js";

/** The wire form of an envelope an agent seals to its own current encryption keys. */
export function sealToSelf(self: RingSelf, contents: EnvelopeContents): OwnEnvelopeBody {
	const { sealed, signature } = sealEnvelope(
		contents,
		{ agentId: self.agentId, ...self.encryptionPublic },
		self.signingSeed,
	);
	return {
		sealed: toBase64Url(sealed),
		signature: toBase64Url(signature),
		kid: self.signingKid,
		max_epoch: contents.maxEpoch,
		recipient_enc_kid: self.encKid,
	};
}

/**
 * Starts epoch `e + 1` when `keys` says rotation is due and this agent holds the ring. The loser of a
 * concurrent rotation refetches and tries once more. Returns the keys as the server now has them
 * (the input when nothing was due, or when this agent lacks the newest epoch to rotate from: a
 * rotation from a ring with a hole would hand every seat a ring the hole makes unreadable).
 */
export async function rotateIfDue(
	ctx: RingContext,
	keys: SpaceKeysRead,
): Promise<SpaceKeysRead> {
	let current = keys;
	for (let attempt = 0; attempt < 2 && current.rotation_due; attempt += 1) {
		const ring = await loadRing(ctx, current);
		const newest = newestEpochOf(current);
		if (ring === undefined || newest === undefined || !ring.epochs.has(newest)) return current;
		const epoch = newest + 1;
		const key = crypto.getRandomValues(new Uint8Array(32));
		const commitment = keyCommitment(key, ctx.spaceId, epoch);
		const grown = withEpochs(ring, [{ epoch, key }]);
		try {
			await postEpoch(
				ctx.http,
				ctx.groupId,
				{
					epoch,
					key_commitment: toBase64Url(commitment),
					signature: toBase64Url(
						signEpoch(
							ctx.self.signingSeed,
							ctx.spaceId,
							epoch,
							commitment,
							pathKeyCommitment(ring.pathKey, ctx.spaceId),
						),
					),
					kid: ctx.self.signingKid,
					envelope: sealToSelf(ctx.self, ringContents(ctx.spaceId, grown, epoch)),
				},
				ctx,
			);
		} catch (error) {
			if (!(error instanceof StaleEpochError)) throw error;
			current = await getSpaceKeys(ctx.http, ctx.groupId, ctx);
			continue;
		}
		ctx.state.storeRing(ctx.spaceId, ringToRecord(grown));
		return getSpaceKeys(ctx.http, ctx.groupId, ctx);
	}
	return current;
}
