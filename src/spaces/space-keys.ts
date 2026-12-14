// Epoch keys: the two HKDF subkeys, the key commitment and the rotator's epoch signature.
import { ed25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat, equalBytes } from "../crypto/bytes.js";
import { verifyEd25519Strict } from "../crypto/ed25519-strict.js";
import { domain, epochBytes, idBytes } from "./space-wire.js";

const KEY_COMMIT_DOMAIN = domain("rine.v1.space-key-commit");
const EPOCH_SIG_DOMAIN = domain("rine.v1.space-epoch-sig");

export interface EpochSubkeys {
	/** Encrypts `enc_meta`. */
	metaKey: Uint8Array;
	/** Wraps each version's file key. */
	wrapKey: Uint8Array;
}

/** `HKDF-SHA256(ikm = epoch_key, salt = space_id, info = "rine.v1.space-meta" | "rine.v1.space-wrap")`. */
export function epochSubkeys(
	epochKey: Uint8Array,
	spaceId: string,
): EpochSubkeys {
	const salt = idBytes(spaceId, "space id");
	return {
		metaKey: hkdf(sha256, epochKey, salt, ascii("rine.v1.space-meta"), 32),
		wrapKey: hkdf(sha256, epochKey, salt, ascii("rine.v1.space-wrap"), 32),
	};
}

/** `HMAC-SHA256(epoch_key, "rine.v1.space-key-commit" || 0x00 || space_id || u32(epoch))`. */
export function keyCommitment(
	epochKey: Uint8Array,
	spaceId: string,
	epoch: number,
): Uint8Array {
	return hmac(
		sha256,
		epochKey,
		concat(KEY_COMMIT_DOMAIN, idBytes(spaceId, "space id"), epochBytes(epoch)),
	);
}

/** True when `epochKey` is the key the server-held `commitment` names. */
export function matchesCommitment(
	epochKey: Uint8Array,
	spaceId: string,
	epoch: number,
	commitment: Uint8Array,
): boolean {
	return equalBytes(keyCommitment(epochKey, spaceId, epoch), commitment);
}

/**
 * `"rine.v1.space-epoch-sig" || 0x00 || space_id || u32(epoch) || key_commitment || path_key_commitment`.
 * Every epoch signature restates the space's path key commitment, so a reader needs only the
 * signature of the epoch it reads under, never the creator's key.
 */
export function epochSigningInput(
	spaceId: string,
	epoch: number,
	epochCommitment: Uint8Array,
	pathKeyCommitment: Uint8Array,
): Uint8Array {
	return concat(
		EPOCH_SIG_DOMAIN,
		idBytes(spaceId, "space id"),
		epochBytes(epoch),
		epochCommitment,
		pathKeyCommitment,
	);
}

/** The rotating agent's Ed25519 signature over its new epoch's commitment and the path key commitment. */
export function signEpoch(
	signingSeed: Uint8Array,
	spaceId: string,
	epoch: number,
	epochCommitment: Uint8Array,
	pathKeyCommitment: Uint8Array,
): Uint8Array {
	return ed25519.sign(
		epochSigningInput(spaceId, epoch, epochCommitment, pathKeyCommitment),
		signingSeed,
	);
}

export function verifyEpochSignature(
	signingPublicKey: Uint8Array,
	spaceId: string,
	epoch: number,
	epochCommitment: Uint8Array,
	pathKeyCommitment: Uint8Array,
	signature: Uint8Array,
): boolean {
	return verifyEd25519Strict(
		signingPublicKey,
		epochSigningInput(spaceId, epoch, epochCommitment, pathKeyCommitment),
		signature,
	);
}
