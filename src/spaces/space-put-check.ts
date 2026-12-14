// What a put refuses before anything is encrypted or uploaded: a refused write must not leave a
// charged blob behind. The order is the Python twin's: path, note, media type, name, meta size.
import { ManifestInvalidError } from "../errors-files-reader.js";
import { mediaTypeProblem, nameProblem, noteProblem } from "../files/manifest-names.js";
import { toBase64Url } from "../crypto/keys.js";
import { NONCE_SIZE, TAG_SIZE } from "./space-aead.js";
import { SpaceMetaTooLargeError, SpaceNoteError } from "./space-errors.js";
import { ENC_META_MAX_BYTES, type FileMeta, metaJson } from "./space-meta.js";
import { requireSpacePath } from "./space-path.js";

export interface PutDescription {
	/** The file name shown to readers; the last segment of the path when absent. */
	name?: string;
	mediaType?: string;
	note?: string;
}

const DEFAULT_MEDIA_TYPE = "application/octet-stream";
const DIGEST_PLACEHOLDER = toBase64Url(new Uint8Array(32));

/**
 * The meta a put of `size` bytes will seal, with the digest still to fill in (a placeholder of the
 * same length stands in for it, so the size check is exact). Throws the typed error of the first
 * thing the write could not seal or a reader would not show.
 */
export function checkPut(path: string, size: number, options: PutDescription): FileMeta {
	const normal = requireSpacePath(path);
	const { note } = options;
	const noted = note === undefined ? undefined : noteProblem(note);
	if (noted) throw new SpaceNoteError(noted);
	const mediaType = options.mediaType ?? DEFAULT_MEDIA_TYPE;
	if (mediaTypeProblem(mediaType)) throw new ManifestInvalidError("bad_media_type");
	const name = options.name ?? normal.slice(normal.lastIndexOf("/") + 1);
	if (nameProblem(name)) throw new ManifestInvalidError("bad_name");
	const meta: FileMeta = {
		path: normal,
		name,
		media_type: mediaType,
		size,
		sha256_plain: DIGEST_PLACEHOLDER,
		...(note === undefined ? {} : { note }),
	};
	const sealed = new TextEncoder().encode(metaJson(meta)).length + NONCE_SIZE + TAG_SIZE;
	if (sealed > ENC_META_MAX_BYTES) throw new SpaceMetaTooLargeError(sealed, ENC_META_MAX_BYTES);
	return meta;
}
