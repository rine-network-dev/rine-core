// The space's path key commitment. The path key rides in every key envelope and nothing else ties
// it to the space, so without this a member who can seal an envelope could hand a recipient another
// path key and every tag the recipient computed would miss the real entries. The commitment is
// attested by the epoch signatures (see `epochSigningInput`): a reader checks it under the
// signature of the envelope's `max_epoch`, never under the creator's key.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concat, equalBytes } from "../crypto/bytes.js";
import { verifyEpochSignature } from "./space-keys.js";
import { domain, idBytes } from "./space-wire.js";

const COMMIT_DOMAIN = domain("rine.v1.space-path-commit");

/**
 * What a reader holds for `max_epoch`: the stored path key commitment and that epoch's signature
 * with its rotator's key. The epoch's own commitment is not part of it: the caller passes the one
 * the epoch key was checked against, so a single value feeds both checks.
 */
export interface PathKeyAttestation {
	/** The server-held `path_key_commitment`. */
	pathKeyCommitment: Uint8Array;
	/** The rotator's signature over the epoch, which covers both commitments. */
	signature: Uint8Array;
	rotatorSigningPk: Uint8Array;
}

/** `HMAC-SHA256(path_key, "rine.v1.space-path-commit" || 0x00 || space_id)`. */
export function pathKeyCommitment(
	pathKey: Uint8Array,
	spaceId: string,
): Uint8Array {
	return hmac(sha256, pathKey, concat(COMMIT_DOMAIN, idBytes(spaceId, "space id")));
}

/**
 * True when `max_epoch`'s signature covers `epochCommitment` (the commitment the epoch key was
 * checked against) and the stored path key commitment, and `pathKey` hashes to the latter. All must
 * hold: a matching commitment nobody signed authenticates nothing.
 */
export function pathKeyAttested(
	pathKey: Uint8Array,
	spaceId: string,
	maxEpoch: number,
	epochCommitment: Uint8Array,
	attestation: PathKeyAttestation,
): boolean {
	return (
		verifyEpochSignature(
			attestation.rotatorSigningPk,
			spaceId,
			maxEpoch,
			epochCommitment,
			attestation.pathKeyCommitment,
			attestation.signature,
		) &&
		equalBytes(pathKeyCommitment(pathKey, spaceId), attestation.pathKeyCommitment)
	);
}
