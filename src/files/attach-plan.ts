// Deciding how each attachment travels: inline in the payload, as a blob to upload, or (for a
// received entry being forwarded) as it is. Nothing here touches the network, so a payload that
// cannot fit is refused before the first upload.
import { sha256 } from "@noble/hashes/sha2.js";
import { toBase64Url } from "../crypto/keys.js";
import { InlineBudgetExceededError, ManifestInvalidError } from "../errors-files-reader.js";
import { cipherSizeFor } from "./blob-format.js";
import { mediaTypeProblem, senderName } from "./manifest-names.js";
import { assertInlineBudget, attachToPayload, pickEntryKind } from "./manifest-payload.js";
import {
	type AttachmentEntry,
	BLOB_ALG,
	type BlobEntry,
	INLINE_ENTRY_MAX,
	INLINE_PAYLOAD_MAX,
	type InlineEntry,
	type ReplacesRef,
} from "./manifest-types.js";

const DEFAULT_MEDIA_TYPE = "application/octet-stream";
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const B64U_32 = "A".repeat(43);
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A file to attach: bytes in, no path. */
export interface AttachInput {
	name: string;
	bytes: Uint8Array;
	/** Advisory; defaults to `application/octet-stream`. */
	mediaType?: string;
	/** `false` forces a blob; `true` refuses to send the file unless it can go inline; unset lets the sizes decide. */
	inline?: boolean;
	replaces?: ReplacesRef;
}

/** What `buildAttachments` takes: a new file, or an entry of a received message to forward as it is. */
export type AttachSource = AttachInput | AttachmentEntry;

export interface Prepared {
	name: string;
	mediaType: string;
	bytes: Uint8Array;
	sha256Plain: string;
	text: string | null;
	inline: boolean | undefined;
	replaces: ReplacesRef | undefined;
}

export type Planned = { entry: AttachmentEntry } | { upload: Prepared };

const isEntry = (source: AttachSource): source is AttachmentEntry => "kind" in source;

const withReplaces = (replaces: ReplacesRef | undefined): { replaces?: ReplacesRef } =>
	replaces === undefined ? {} : { replaces };

function prepare(input: AttachInput, index: number): Prepared {
	const named = senderName(input.name);
	if ("problem" in named) throw new ManifestInvalidError("bad_name", index);
	const mediaType = input.mediaType ?? DEFAULT_MEDIA_TYPE;
	if (mediaTypeProblem(mediaType)) throw new ManifestInvalidError("bad_media_type", index);
	let text: string | null = null;
	try {
		text = utf8Decoder.decode(input.bytes);
	} catch {
		// not UTF-8: it can only be a blob
	}
	return {
		name: named.name,
		mediaType,
		bytes: input.bytes,
		sha256Plain: toBase64Url(sha256(input.bytes)),
		text,
		inline: input.inline,
		replaces: input.replaces,
	};
}

function inlineEntry(item: Prepared, text: string): InlineEntry {
	return {
		kind: "inline",
		name: item.name,
		media_type: item.mediaType,
		size: item.bytes.length,
		sha256_plain: item.sha256Plain,
		text,
		...withReplaces(item.replaces),
	};
}

export function blobEntry(
	item: Prepared,
	fields: Pick<BlobEntry, "blob_id" | "key" | "key_commit" | "sha256_cipher">,
): BlobEntry {
	return {
		kind: "blob",
		name: item.name,
		media_type: item.mediaType,
		size: item.bytes.length,
		sha256_plain: item.sha256Plain,
		alg: BLOB_ALG,
		cipher_size: cipherSizeFor(item.bytes.length),
		...fields,
		...withReplaces(item.replaces),
	};
}

/** A blob entry with fixed-width stand-ins for what upload fills in, so it serializes to the real entry's length. */
const placeholderEntry = (item: Prepared): BlobEntry =>
	blobEntry(item, { blob_id: ZERO_UUID, key: B64U_32, key_commit: B64U_32, sha256_cipher: B64U_32 });

/** The serialized payload's size, or what it would be if it passed the limit. */
function serializedSize(payload: unknown, entries: readonly AttachmentEntry[]): number {
	try {
		return assertInlineBudget(attachToPayload(payload, entries));
	} catch (error) {
		if (error instanceof InlineBudgetExceededError) return error.size;
		throw error;
	}
}

/** A forwarded entry belongs to a new message, so a `replaces` claim made in the old one is dropped. */
function forwarded(entry: AttachmentEntry): AttachmentEntry {
	const { replaces: _dropped, ...rest } = entry;
	return rest;
}

/** Why `inline: true` cannot be honoured: no text, a file past the inline limit, or a payload past the budget. */
function inlineRefusal(item: Prepared, index: number, serializedIfInline: number): Error {
	if (item.text === null) return new ManifestInvalidError("inline_text_missing", index);
	if (item.bytes.length > INLINE_ENTRY_MAX) return new InlineBudgetExceededError(item.bytes.length, INLINE_ENTRY_MAX);
	return new InlineBudgetExceededError(serializedIfInline, INLINE_PAYLOAD_MAX);
}

/** Decides each entry in order: inline while the text fits and the budget holds for everything after it, else blob. */
export function plan(sources: readonly AttachSource[], payload: unknown): Planned[] {
	const items = sources.map((source, index) => (isEntry(source) ? forwarded(source) : prepare(source, index)));
	const shape = (item: Prepared | AttachmentEntry): AttachmentEntry => ("kind" in item ? item : placeholderEntry(item));
	const decided: Planned[] = [];
	const entries: AttachmentEntry[] = [];
	for (const [index, item] of items.entries()) {
		if ("kind" in item) {
			decided.push({ entry: item });
			entries.push(item);
			continue;
		}
		const candidate = item.text === null ? null : inlineEntry(item, item.text);
		const size = item.bytes.length;
		const rest = items.slice(index + 1).map(shape);
		const withInline = candidate === null ? 0 : serializedSize(payload, [...entries, candidate, ...rest]);
		const fits = pickEntryKind({ utf8: candidate !== null, size, force: item.inline === false, serializedIfInline: withInline });
		if (candidate !== null && fits === "inline") {
			decided.push({ entry: candidate });
			entries.push(candidate);
			continue;
		}
		if (item.inline === true) throw inlineRefusal(item, index, withInline);
		decided.push({ upload: item });
		entries.push(placeholderEntry(item));
	}
	assertInlineBudget(attachToPayload(payload, entries));
	return decided;
}
