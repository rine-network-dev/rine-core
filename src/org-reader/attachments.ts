/**
 * What a dashboard may see of a message's attachments: never the manifest itself.
 *
 * A manifest entry for a blob carries the content key and its commitment, which open the file for
 * anyone who can fetch the ciphertext. Every opened payload goes through {@link splitPayload}
 * before it is shown: the `attachments` member is dropped from the text and an {@link AttachmentListing} of
 * display fields travels beside it. The entries are read by `attachmentsFromPlaintext`, never here.
 * This is the twin of the fleet reader's `org_reader/attachments.py`.
 */
import { withoutManifest } from "../crypto/thread-text.js";
import { attachmentsFromPlaintext } from "../files/receive.js";
import { type Json, isObject } from "./guards.js";
import type { RowBlob } from "./rows.js";

/** The display fields of one attachment; no key material ever enters them. */
export interface ListedAttachment {
	readonly index: number;
	readonly name: string;
	readonly size: number;
	readonly mediaType: string;
	/** `null` for an inline entry. */
	readonly blobId: string | null;
}

/** A message's attachments, and why its manifest was refused if it was. */
export interface AttachmentListing {
	readonly entries: readonly ListedAttachment[];
	/** The refusal reason when the manifest failed validation; none of its entries are listed then. */
	readonly malformed: string | null;
}

export const NO_ATTACHMENTS: AttachmentListing = { entries: [], malformed: null };

/** A run of byte-order marks at the start of a body, which `JSON.parse` and Python's `json` both refuse. */
const LEADING_BOMS = /^\uFEFF+/;

const NON_ASCII = /[\u007f-\uffff]/g;

/** `json.dumps(value, separators=(",", ":"))` as Python writes it: ASCII only, `\uXXXX` in lowercase. */
function pythonCompactJson(value: unknown): string {
	return JSON.stringify(value).replace(
		NON_ASCII,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/**
 * Python's `json` reads the bare tokens `NaN`, `Infinity` and `-Infinity`, which `JSON.parse` refuses,
 * and the Python SDK writes them (`allow_nan`). A body carrying one beside a manifest must still lose
 * the manifest, so those tokens are lifted to marker strings before parsing and put back after.
 */
const MARKER = "\uE000";
const BARE_TOKEN = /-?Infinity|NaN/y;
/** What follows a bare token standing as a member name, which Python's `json` refuses. */
const BEFORE_COLON = /[ \t\n\r]*:/y;
/** A marker string as `pythonCompactJson` writes it, its private-use character escaped. */
const MARKED = /"\\ue000(-?Infinity|NaN)"/g;
/** The marker character, raw or escaped, already in a body: lifting would be ambiguous. */
const MARKER_IN_TEXT = /\uE000|\\u[eE]000/;

/**
 * `text` with each bare `NaN` / `Infinity` / `-Infinity` outside a string as a marker string; `null`
 * when it has none, or when one stands where a member name belongs (it must not parse as a key).
 */
function liftBareTokens(text: string): string | null {
	const out: string[] = [];
	let lifted = false;
	for (let i = 0; i < text.length; ) {
		const char = text[i] as string;
		if (char === '"') {
			let end = i + 1;
			while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
			out.push(text.slice(i, end + 1));
			i = end + 1;
			continue;
		}
		BARE_TOKEN.lastIndex = i;
		const token = BARE_TOKEN.exec(text)?.[0];
		if (token === undefined) {
			out.push(char);
			i += 1;
			continue;
		}
		BEFORE_COLON.lastIndex = i + token.length;
		if (BEFORE_COLON.test(text)) return null;
		out.push(`"${MARKER}${token}"`);
		lifted = true;
		i += token.length;
	}
	return lifted ? out.join("") : null;
}

/**
 * Parse like Python's `json`: a body whose only fault is bare `NaN`-style tokens still parses.
 * `lifted` says whether tokens were turned into markers, which the caller must then put back.
 */
function parseLeniently(plaintext: string): { payload: unknown; lifted: boolean } {
	try {
		return { payload: JSON.parse(plaintext), lifted: false };
	} catch (error) {
		const lifted = liftBareTokens(plaintext);
		if (lifted === null || MARKER_IN_TEXT.test(plaintext)) throw error;
		return { payload: JSON.parse(lifted), lifted: true };
	}
}

/** The two names every blob entry a receiver opens spells: its `alg` value and its `key_commit` member. */
const KEY_NAMES = /key_commit|rine\.v1\.blob/;
/** A JSON `\u` escape of an ASCII character, which can spell either name. */
const ASCII_ESCAPE = /\\u00([0-7][0-9a-fA-F])/g;

/**
 * Whether `text` names a blob entry (and so may show its key), written out or through `\u` escapes.
 * NULs are dropped first, so a UTF-16 body read as UTF-8 is judged by its letters.
 */
function namesBlobEntry(text: string): boolean {
	const flat = text
		.replaceAll("\0", "")
		.replace(ASCII_ESCAPE, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
	return KEY_NAMES.test(flat);
}

/**
 * `plaintext` with its `attachments` member removed; any other text unchanged. Detection is lenient
 * on purpose: a body a stricter reader would not take for a manifest still loses the member rather
 * than showing a key. Whatever text would be shown, parsed or not, is withheld (`""`) when it
 * {@link namesBlobEntry}: an entry a receiver opens carries `alg: "rine.v1.blob"` and a `key_commit`
 * beside its `key`, so a manifest cannot reach a viewer unless a name was edited away, and then no
 * receiver opens it. A message that merely quotes one of those names is blank too, on purpose. `null`
 * is a body too deeply nested to parse or write: it could hold a manifest, so it is withheld with
 * its listing. Leading byte-order marks are not JSON and `JSON.parse` refuses them, so they are
 * skipped before parsing, as the fleet reader skips them. The fleet reader applies the same rule.
 */
function textWithoutManifest(plaintext: string): string | null {
	let shown = plaintext;
	try {
		const { payload, lifted } = parseLeniently(plaintext.replace(LEADING_BOMS, ""));
		if (isObject(payload) && Object.hasOwn(payload, "attachments")) {
			const written = pythonCompactJson(withoutManifest(payload));
			shown = lifted ? written.replace(MARKED, "$1") : written;
		}
	} catch (error) {
		if (error instanceof RangeError) return null;
	}
	return namesBlobEntry(shown) ? "" : shown;
}

/** The text to show for an opened payload, and its attachments' display fields. */
export function splitPayload(plaintext: string): { text: string; manifest: AttachmentListing } {
	const text = textWithoutManifest(plaintext);
	if (text === null) return { text: "", manifest: NO_ATTACHMENTS };
	const { attachments, malformed } = attachmentsFromPlaintext(plaintext);
	return {
		text,
		manifest: {
			entries: attachments.map(({ index, entry }) => ({
				index,
				name: entry.name,
				size: entry.size,
				mediaType: entry.media_type,
				blobId: entry.kind === "blob" ? entry.blob_id : null,
			})),
			malformed: malformed === null ? null : malformed.reason,
		},
	};
}

/**
 * The wire listing of a manifest: each entry's display fields, with `expires` read from the
 * message's own `blobs` (`null` when it came with none or does not name the blob).
 */
export function manifestToJson(manifest: AttachmentListing, blobs: readonly RowBlob[] | null): Json[] {
	return manifest.entries.map((entry) => ({
		index: entry.index,
		name: entry.name,
		size: entry.size,
		media_type: entry.mediaType,
		blob_id: entry.blobId,
		expires: blobs?.find((blob) => blob.blobId === entry.blobId)?.expires ?? null,
	}));
}
