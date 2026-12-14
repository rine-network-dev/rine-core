// A version's signed input, its hash and the row shape the server returns (`VersionRead`, byte fields b64u).
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat, lp, u64be } from "../crypto/bytes.js";
import { verifyEd25519Strict } from "../crypto/ed25519-strict.js";
import { fromBase64Url, toBase64Url } from "../crypto/keys.js";
import { ZERO32, domain, epochBytes, idBytes } from "./space-wire.js";

const SIG_DOMAIN = domain("rine.v1.space-sig");
const HASH_DOMAIN = domain("rine.v1.space-version-hash");
const SIGNATURE_SIZE = 64;

/** `live` and `superseded` rows carry their bulk fields; every other state is a tombstone state. */
export type VersionState =
	| "live"
	| "superseded"
	| "pruned"
	| "purged"
	| "erased"
	| "expired";

/** The fields of `VersionRead` that a verifier needs; the others (ids, sizes, times) are not signed. */
export interface SpaceVersionRow {
	n: number;
	state: VersionState;
	path_tag: string;
	key_epoch: number;
	sha256_cipher: string | null;
	key_commit: string | null;
	enc_meta: string | null;
	enc_meta_sha256: string;
	wrapped_file_key: string | null;
	prev_version_hash: string | null;
	version_hash: string;
	author_kid: string;
	signature: string;
}

/** Everything the signature covers. A null `sha256Cipher` or `keyCommit` is a tombstone's; a null `prevVersionHash` is n = 1. */
export interface VersionSigningFields {
	spaceId: string;
	pathTag: string;
	n: number;
	sha256Cipher: Uint8Array | null;
	keyCommit: Uint8Array | null;
	encMetaSha256: Uint8Array;
	keyEpoch: number;
	prevVersionHash: Uint8Array | null;
}

/** `"rine.v1.space-sig" || 0x00 || space_id || lp(ASCII(path_tag)) || u64(n) || sha256_cipher || key_commit || SHA-256(enc_meta) || u32(key_epoch) || prev_version_hash`. */
export function versionSigningInput(fields: VersionSigningFields): Uint8Array {
	return concat(
		SIG_DOMAIN,
		idBytes(fields.spaceId, "space id"),
		lp(ascii(fields.pathTag)),
		u64be(fields.n),
		fields.sha256Cipher ?? ZERO32,
		fields.keyCommit ?? ZERO32,
		fields.encMetaSha256,
		epochBytes(fields.keyEpoch),
		fields.prevVersionHash ?? ZERO32,
	);
}

/** `SHA-256("rine.v1.space-version-hash" || 0x00 || signed_input || signature)`. */
export function versionHash(
	signingInput: Uint8Array,
	signature: Uint8Array,
): Uint8Array {
	return sha256(concat(HASH_DOMAIN, signingInput, signature));
}

export interface SignedVersion {
	signingInput: Uint8Array;
	signature: Uint8Array;
	versionHash: Uint8Array;
}

export function signVersion(
	signingSeed: Uint8Array,
	fields: VersionSigningFields,
): SignedVersion {
	const signingInput = versionSigningInput(fields);
	const signature = ed25519.sign(signingInput, signingSeed);
	return {
		signingInput,
		signature,
		versionHash: versionHash(signingInput, signature),
	};
}

/** `size` bytes from canonical unpadded base64url, or null when the text is not exactly that. */
function decodeFixed(text: string, size: number): Uint8Array | null {
	const bytes = fromBase64Url(text);
	return bytes.length === size && toBase64Url(bytes) === text ? bytes : null;
}

/** A row's signed fields and its stored signature, or null when a byte field is malformed. */
export function rowSigned(
	spaceId: string,
	row: SpaceVersionRow,
): { fields: VersionSigningFields; signature: Uint8Array } | null {
	const optional = (text: string | null): Uint8Array | null | undefined =>
		text === null ? null : (decodeFixed(text, 32) ?? undefined);
	const sha256Cipher = optional(row.sha256_cipher);
	const keyCommit = optional(row.key_commit);
	const prevVersionHash = optional(row.prev_version_hash);
	const encMetaSha256 = decodeFixed(row.enc_meta_sha256, 32);
	const signature = decodeFixed(row.signature, SIGNATURE_SIZE);
	const { path_tag: pathTag, n, key_epoch: keyEpoch } = row;
	if (
		!Number.isSafeInteger(n) ||
		n < 1 ||
		!Number.isInteger(keyEpoch) ||
		keyEpoch < 0 ||
		keyEpoch > 0xffffffff ||
		sha256Cipher === undefined ||
		keyCommit === undefined ||
		prevVersionHash === undefined ||
		encMetaSha256 === null ||
		signature === null
	) {
		return null;
	}
	return {
		fields: {
			spaceId,
			pathTag,
			n,
			sha256Cipher,
			keyCommit,
			encMetaSha256,
			keyEpoch,
			prevVersionHash,
		},
		signature,
	};
}

/** Whether a row's signature verifies under `publicKey`, over the input rebuilt from the row itself. */
export function verifyRowSignature(
	spaceId: string,
	row: SpaceVersionRow,
	publicKey: Uint8Array,
): boolean {
	const signed = rowSigned(spaceId, row);
	return (
		signed !== null &&
		verifyEd25519Strict(
			publicKey,
			versionSigningInput(signed.fields),
			signed.signature,
		)
	);
}
