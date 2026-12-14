// Sender-side manifest rules: building the payload, the fallback line older clients show,
// the inline budget, the inline-or-blob choice and the attachments digest.
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat, lp, u64be } from "../crypto/bytes.js";
import { fromBase64Url } from "../crypto/keys.js";
import {
	AttachmentsKeyReservedError,
	AttachmentsNeedObjectPayloadError,
	AttachmentsTextNotStringError,
	InlineBudgetExceededError,
} from "../errors-files-reader.js";
import { strictUtf8 } from "./manifest-names.js";
import {
	ATTACHMENTS_SCHEMA,
	type AttachmentEntry,
	INLINE_ENTRY_MAX,
	INLINE_PAYLOAD_MAX,
} from "./manifest-types.js";

const FALLBACK_NAMES_SHOWN = 5;
const DIGEST_LABEL = ascii("rine.v1.attachments-digest");
const FALLBACK_SEPARATOR = "\n\n";

/** One decimal above 1 MB, whole KB below it, `1 KB = 1000 B`; the one rendering both stacks share. */
export function formatSize(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	if (bytes < 1_000_000) return `${Math.floor((bytes + 500) / 1000)} KB`;
	const tenths = Math.floor((bytes + 50_000) / 100_000);
	return `${Math.floor(tenths / 10)}.${tenths % 10} MB`;
}

/** `[N attachment(s): name (size), ...]`, at most five names then `+K more`. */
export function fallbackLine(entries: readonly { name: string; size: number }[]): string {
	const shown = entries.slice(0, FALLBACK_NAMES_SHOWN).map((entry) => `${entry.name} (${formatSize(entry.size)})`);
	const rest = entries.length - shown.length;
	if (rest > 0) shown.push(`+${rest} more`);
	return `[${entries.length} attachment${entries.length === 1 ? "" : "s"}: ${shown.join(", ")}]`;
}

/** `text` without the fallback suffix, only when the suffix is this reader's own rendering of `entries`. */
export function stripFallback(text: string, entries: readonly { name: string; size: number }[]): string {
	const line = fallbackLine(entries);
	if (text === line) return "";
	const suffix = FALLBACK_SEPARATOR + line;
	return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

/**
 * The payload a sender signs: the caller's object with the fallback line appended to `text` and the
 * manifest under `attachments`. Refuses a payload that is not an object, that already has an
 * `attachments` key, or whose `text` is not a string.
 */
export function attachToPayload(
	payload: unknown,
	entries: readonly AttachmentEntry[],
): Record<string, unknown> {
	if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
		throw new AttachmentsNeedObjectPayloadError();
	}
	if (Object.hasOwn(payload, "attachments")) throw new AttachmentsKeyReservedError();
	const { text } = payload as { text?: unknown };
	if (Object.hasOwn(payload, "text") && typeof text !== "string") throw new AttachmentsTextNotStringError();
	const line = fallbackLine(entries);
	return { ...payload, text: text ? text + FALLBACK_SEPARATOR + line : line, attachments: entries };
}

/** The envelope `payload_schema` marker: set only when a blob is attached, so inline-only messages show no sign. */
export const payloadSchemaFor = (blobIds: readonly string[]): string | null =>
	blobIds.length > 0 ? ATTACHMENTS_SCHEMA : null;

/**
 * Throws unless the payload serializes to at most {@link INLINE_PAYLOAD_MAX} UTF-8 bytes. A string
 * with a lone surrogate is refused first, before any length is taken. Returns the byte length.
 */
export function assertInlineBudget(payload: unknown): number {
	const serialized = JSON.stringify(payload, (_key, value: unknown) => {
		if (typeof value === "string") strictUtf8(value);
		return value;
	});
	const size = strictUtf8(serialized).length;
	if (size > INLINE_PAYLOAD_MAX) throw new InlineBudgetExceededError(size, INLINE_PAYLOAD_MAX);
	return size;
}

/** Inline for UTF-8 text up to 32 KiB while the payload budget holds, else blob; `force` always means blob. */
export function pickEntryKind(input: {
	utf8: boolean;
	size: number;
	force: boolean;
	serializedIfInline: number;
}): "inline" | "blob" {
	const { utf8, size, force, serializedIfInline } = input;
	return utf8 && !force && size <= INLINE_ENTRY_MAX && serializedIfInline <= INLINE_PAYLOAD_MAX ? "inline" : "blob";
}

/** What a later step-up approval binds to: the text, and each entry's name, size and plaintext hash, in order. */
export function attachmentsDigest(
	text: string,
	entries: readonly { name: string; size: number; sha256_plain: string }[],
): Uint8Array {
	return sha256(
		concat(
			DIGEST_LABEL,
			new Uint8Array(1),
			lp(strictUtf8(text)),
			...entries.map((entry) =>
				concat(lp(strictUtf8(entry.name)), u64be(entry.size), fromBase64Url(entry.sha256_plain)),
			),
		),
	);
}
