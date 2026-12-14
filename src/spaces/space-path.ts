// Space paths: NFC normalisation, the keyed path tag and the reader's path binding check.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat } from "../crypto/bytes.js";
import { toBase64Url } from "../crypto/keys.js";
import { FORBIDDEN_NAME_CHARACTERS } from "../files/file-names.js";
import {
	type PathProblem,
	SpaceMetaMismatchError,
	SpacePathError,
} from "./space-errors.js";
import { domain } from "./space-wire.js";

export const PATH_SEGMENT_MAX_BYTES = 255;
export const PATH_MAX_BYTES = 1024;

const PATH_TAG_DOMAIN = domain("rine.v1.space-path");
const utf8Length = (text: string): number => ascii(text).length;

export type PathResult =
	| { ok: true; path: string }
	| { ok: false; problem: PathProblem };

function problemOf(path: string): PathProblem | null {
	if (path.length === 0) return "empty";
	if (path.includes("\\")) return "backslash";
	if (FORBIDDEN_NAME_CHARACTERS.test(path)) return "forbidden_character";
	if (path.startsWith("/") || path.endsWith("/")) return "edge_slash";
	if (utf8Length(path) > PATH_MAX_BYTES) return "path_too_long";
	for (const segment of path.split("/")) {
		if (segment === "" || segment === "." || segment === "..")
			return "bad_segment";
		if (utf8Length(segment) > PATH_SEGMENT_MAX_BYTES) return "segment_too_long";
	}
	return null;
}

/** NFC first (the tag must be stable across input forms), then the checks; a path is normalised, not refused, for being non-NFC. */
export function normalizeSpacePath(input: unknown): PathResult {
	if (typeof input !== "string") return { ok: false, problem: "not_string" };
	const path = input.normalize("NFC");
	const problem = problemOf(path);
	return problem ? { ok: false, problem } : { ok: true, path };
}

/** The normalised path, or a {@link SpacePathError}. */
export function requireSpacePath(input: unknown): string {
	const result = normalizeSpacePath(input);
	if (!result.ok) throw new SpacePathError(result.problem);
	return result.path;
}

/** `b64u(HMAC-SHA256(path_key, "rine.v1.space-path" || 0x00 || path))` of the normalised `input`. */
export function pathTag(pathKey: Uint8Array, input: string): string {
	return toBase64Url(
		hmac(
			sha256,
			pathKey,
			concat(PATH_TAG_DOMAIN, ascii(requireSpacePath(input))),
		),
	);
}

/**
 * The reader's binding check: the decrypted `meta.path`, re-normalised and re-tagged, must give the
 * entry's `path_tag`. Without it a member could file a second `index.md` under a random tag.
 */
export function checkPathBinding(
	pathKey: Uint8Array,
	entryTag: string,
	metaPath: unknown,
): string {
	const result = normalizeSpacePath(metaPath);
	if (!result.ok || pathTag(pathKey, result.path) !== entryTag) {
		throw new SpaceMetaMismatchError("path_tag");
	}
	return result.path;
}
