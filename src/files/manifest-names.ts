// What a manifest may call a file and its media type, and the strict UTF-8 measure the manifest
// rules share. Each check returns null when it accepts, so a reader can name the refusal.
import { ForbiddenCharacterError } from "../errors-files-reader.js";
import { FORBIDDEN_NAME_CHARACTERS } from "./file-names.js";

export const NAME_MAX_BYTES = 255;
export const MEDIA_TYPE_MAX_BYTES = 127;
export const NOTE_MAX_CHARS = 280;
const MEDIA_TYPE = /^[!-.0-~]+\/[!-.0-~]+$/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const encoder = new TextEncoder();

export type NameProblem =
	| "not_string"
	| "empty"
	| "too_long"
	| "not_nfc"
	| "separator"
	| "forbidden_character";
export type MediaTypeProblem = "empty" | "too_long" | "not_lowercase" | "bad_form";

export const hasLoneSurrogate = (text: string): boolean => LONE_SURROGATE.test(text);

/**
 * UTF-8 bytes of `text`, or {@link ForbiddenCharacterError} for a lone surrogate. `TextEncoder` would
 * swap it for U+FFFD, so this stack would measure a length the Python stack refuses to compute.
 */
export function strictUtf8(text: string): Uint8Array {
	if (hasLoneSurrogate(text)) throw new ForbiddenCharacterError();
	return encoder.encode(text);
}

/** Why a name is not a valid manifest name, in the order the checks run, or null. */
export function nameProblem(name: unknown): NameProblem | null {
	if (typeof name !== "string") return "not_string";
	if (name.length === 0) return "empty";
	if (FORBIDDEN_NAME_CHARACTERS.test(name)) return "forbidden_character";
	if (encoder.encode(name).length > NAME_MAX_BYTES) return "too_long";
	if (name !== name.normalize("NFC")) return "not_nfc";
	if (name.includes("/") || name.includes("\\")) return "separator";
	return null;
}

/** What a sender puts in a manifest for a filename: NFC first, then the checks a reader runs. */
export function senderName(input: unknown): { name: string } | { problem: NameProblem } {
	if (typeof input !== "string") return { problem: "not_string" };
	const name = input.normalize("NFC");
	const problem = nameProblem(name);
	return problem ? { problem } : { name };
}

export type NoteProblem = "not_string" | "forbidden_character" | "too_long";

/**
 * A space meta note follows the name character rules, checked before any length is measured, and
 * is at most {@link NOTE_MAX_CHARS} Unicode code points (not UTF-16 units, bytes or graphemes).
 */
export function noteProblem(note: unknown): NoteProblem | null {
	if (typeof note !== "string") return "not_string";
	if (FORBIDDEN_NAME_CHARACTERS.test(note)) return "forbidden_character";
	return Array.from(note).length > NOTE_MAX_CHARS ? "too_long" : null;
}

export function mediaTypeProblem(value: unknown): MediaTypeProblem | null {
	if (typeof value !== "string" || value.length === 0) return "empty";
	if (encoder.encode(value).length > MEDIA_TYPE_MAX_BYTES) return "too_long";
	if (value !== value.toLowerCase()) return "not_lowercase";
	return MEDIA_TYPE.test(value) ? null : "bad_form";
}
