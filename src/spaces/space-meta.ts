// `enc_meta` (the encrypted path, name, size and note of a version) and `wrapped_file_key`.
import { ascii } from "../crypto/bytes.js";
import { parseIntegerJsonBytes } from "../files/integer-json.js";
import { isB64u32, isCount, isObject } from "../files/manifest-fields.js";
import {
	NOTE_MAX_CHARS,
	mediaTypeProblem,
	nameProblem,
	noteProblem,
} from "../files/manifest-names.js";
import { openGcm, sealGcm, sealGcmWith, versionAad } from "./space-aead.js";
import { SpaceMetaMismatchError } from "./space-errors.js";
import { checkPathBinding, requireSpacePath } from "./space-path.js";

export const ENC_META_MAX_BYTES = 2048;
const FILE_KEY_SIZE = 32;

export interface FileMeta {
	path: string;
	name: string;
	media_type: string;
	size: number;
	sha256_plain: string;
	note?: string;
}

/** What a delete tombstone's `enc_meta` holds. */
export interface TombstoneMeta {
	path: string;
	deleted: true;
	note?: string;
}

export type SpaceMeta = FileMeta | TombstoneMeta;

/** Where a version sits: the entry's tag, its number and the epoch its keys come from. */
export interface VersionSlot {
	spaceId: string;
	pathTag: string;
	n: number;
	keyEpoch: number;
}

const aadOf = (slot: VersionSlot): Uint8Array =>
	versionAad(slot.spaceId, slot.pathTag, slot.n, slot.keyEpoch);

/** The meta JSON in the fixed key order the vectors pin; the path is normalised first. */
export function metaJson(meta: SpaceMeta): string {
	if (meta.note !== undefined && noteProblem(meta.note) !== null)
		throw new Error(
			`space: note is over ${NOTE_MAX_CHARS} characters or has a forbidden character`,
		);
	const path = requireSpacePath(meta.path);
	const note = meta.note === undefined ? {} : { note: meta.note };
	if ("deleted" in meta)
		return JSON.stringify({ path, deleted: true, ...note });
	const { name, media_type, size, sha256_plain } = meta;
	return JSON.stringify({
		path,
		name,
		media_type,
		size,
		sha256_plain,
		...note,
	});
}

function checkedSize(sealed: Uint8Array): Uint8Array {
	if (sealed.length > ENC_META_MAX_BYTES)
		throw new Error("space: enc_meta is over 2048 bytes");
	return sealed;
}

export function sealMeta(
	metaKey: Uint8Array,
	meta: SpaceMeta,
	slot: VersionSlot,
): Uint8Array {
	return checkedSize(sealGcm(metaKey, ascii(metaJson(meta)), aadOf(slot)));
}

/** Seal with a caller-supplied nonce (test seam for the vectors). */
export function sealMetaWith(
	metaKey: Uint8Array,
	nonce: Uint8Array,
	meta: SpaceMeta,
	slot: VersionSlot,
): Uint8Array {
	return checkedSize(
		sealGcmWith(metaKey, nonce, ascii(metaJson(meta)), aadOf(slot)),
	);
}

/** The reader rules: a string path; a file's name, media type, size and digest; a note on either kind. */
function parseMeta(value: unknown): SpaceMeta {
	const shape = new SpaceMetaMismatchError("shape");
	if (!isObject(value) || typeof value.path !== "string") throw shape;
	const { path, note } = value;
	if (note !== undefined && noteProblem(note) !== null) throw shape;
	const noted = note === undefined ? {} : { note: note as string };
	if (value.deleted === true) return { path, deleted: true, ...noted };
	const { name, media_type, size, sha256_plain } = value;
	if (
		nameProblem(name) !== null ||
		mediaTypeProblem(media_type) !== null ||
		!isCount(size) ||
		!isB64u32(sha256_plain)
	) {
		throw shape;
	}
	return {
		path,
		name: name as string,
		media_type: media_type as string,
		size,
		sha256_plain,
		...noted,
	};
}

/**
 * Opens `enc_meta` and runs the path binding check against the entry's tag. A failure at any step
 * (the AEAD, the JSON shape, the tag) is a {@link SpaceMetaMismatchError}: the version is not shown.
 */
export function openMeta(
	metaKey: Uint8Array,
	pathKey: Uint8Array,
	encMeta: Uint8Array,
	slot: VersionSlot,
): SpaceMeta {
	const plain = openGcm(metaKey, encMeta, aadOf(slot));
	if (plain === null) throw new SpaceMetaMismatchError("decrypt");
	let parsed: unknown;
	try {
		parsed = parseIntegerJsonBytes(plain);
	} catch {
		throw new SpaceMetaMismatchError("shape");
	}
	const meta = parseMeta(parsed);
	checkPathBinding(pathKey, slot.pathTag, meta.path);
	return meta;
}

/** `nonce || AES-256-GCM(wrap_key, nonce, file_key, vaad)`. */
export function wrapFileKey(
	wrapKey: Uint8Array,
	fileKey: Uint8Array,
	slot: VersionSlot,
): Uint8Array {
	return sealGcm(wrapKey, fileKey, aadOf(slot));
}

/** Seal with a caller-supplied nonce (test seam for the vectors). */
export function wrapFileKeyWith(
	wrapKey: Uint8Array,
	nonce: Uint8Array,
	fileKey: Uint8Array,
	slot: VersionSlot,
): Uint8Array {
	return sealGcmWith(wrapKey, nonce, fileKey, aadOf(slot));
}

/** The file key, or a {@link SpaceMetaMismatchError} when the wrap does not authenticate for this slot. */
export function unwrapFileKey(
	wrapKey: Uint8Array,
	wrapped: Uint8Array,
	slot: VersionSlot,
): Uint8Array {
	const key = openGcm(wrapKey, wrapped, aadOf(slot));
	if (key === null || key.length !== FILE_KEY_SIZE)
		throw new SpaceMetaMismatchError("decrypt");
	return key;
}
