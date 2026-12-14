// What a received file may be called on disk. A port of `fleet/src/fleet/core/file_names.py`
// (`sanitize_name`) over the same vectors; the Python twin is `rine.local_files.file_names`.

/**
 * Control, format, surrogate and unassigned code points and the line and paragraph separators.
 * Unassigned ones are refused so a stack on an older Unicode table fails closed: it reads
 * as malformed a name a newer table accepts, never the reverse.
 */
export const FORBIDDEN_NAME_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Cn}\p{Zl}\p{Zp}]/u;

export const MAX_NAME_CHARS = 100;
/** A file name over 255 bytes fails with ENAMETOOLONG, and 100 CJK characters are 300. */
export const MAX_NAME_BYTES = 240;

/** The name is empty once made safe. */
export class BadFileNameError extends Error {
	constructor() {
		super("Give the file a name with at least one letter or digit.");
		this.name = "BadFileNameError";
	}
}

/** `text` cut to at most `maxBytes` of UTF-8, never inside a character. */
export function clipToBytes(text: string, maxBytes: number): string {
	const kept = Array.from(text);
	while (Buffer.byteLength(kept.join("")) > maxBytes) kept.pop();
	return kept.join("");
}

/**
 * The stored name for a received one, or {@link BadFileNameError}. Basename after either
 * separator, NFKC, then only letters and digits of any script and `_ . , ( ) -` plus single
 * spaces survive: every other run becomes `-`. Leading `.`, `-` and spaces go (no dot-entry,
 * no option lookalike) and the result is capped in characters and in bytes. The output is
 * always a plain filename.
 */
export function sanitizeName(raw: string): string {
	const base = raw.split(/[/\\]/).pop() ?? "";
	const flat = base.normalize("NFKC").replace(/[^\p{L}\p{N}_.,() -]+/gu, "-");
	const capped = Array.from(flat.replace(/ {2,}/g, " ").replace(/^[.\- ]+/, ""))
		.slice(0, MAX_NAME_CHARS)
		.join("");
	const name = clipToBytes(capped, MAX_NAME_BYTES).replace(/ +$/, "");
	if (name === "") throw new BadFileNameError();
	return name;
}
