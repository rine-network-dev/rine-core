// Reader-side manifest rules: whole-array validation and how `replaces` is shown.
import { sha256 } from "@noble/hashes/sha2.js";
import { equalBytes } from "../crypto/bytes.js";
import { fromBase64Url } from "../crypto/keys.js";
import type { ManifestRefusal } from "../errors-files-reader.js";
import { cipherSizeFor } from "./blob-format.js";
import { type Fields, isB64u32, isCount, isObject } from "./manifest-fields.js";
import { hasLoneSurrogate, mediaTypeProblem, nameProblem, strictUtf8 } from "./manifest-names.js";
import { type AttachmentEntry, BLOB_ALG, type ReplacesRef } from "./manifest-types.js";

export * from "./manifest-types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ValidatedEntry {
	index: number;
	entry: AttachmentEntry;
	/** Blob entries only: false when the message's `blob_ids` does not list the blob, so it is not fetched. */
	granted?: boolean;
}

export type ManifestResult =
	| { valid: true; entries: ValidatedEntry[] }
	| { valid: false; reason: ManifestRefusal; index?: number };

export interface ManifestContext {
	/** The tier's attachments-per-message limit. */
	limit: number;
	/** The message's cleartext `blob_ids`; absent on a streamed frame, which leaves every grant unknown. */
	blobIds?: readonly string[];
}

const isUuid = (value: unknown): boolean => typeof value === "string" && UUID.test(value);

function commonProblem(entry: Fields): ManifestRefusal | null {
	if (nameProblem(entry.name)) return "bad_name";
	if (mediaTypeProblem(entry.media_type)) return "bad_media_type";
	if (!isCount(entry.size)) return "bad_size";
	if (!isB64u32(entry.sha256_plain)) return "bad_sha256_plain";
	const { replaces } = entry;
	if (replaces !== undefined && !(isObject(replaces) && isUuid(replaces.message_id) && isCount(replaces.index))) {
		return "bad_replaces";
	}
	return null;
}

function inlineProblem(entry: Fields): ManifestRefusal | null {
	const { text } = entry;
	if (typeof text !== "string") return "inline_text_missing";
	if (hasLoneSurrogate(text)) return "forbidden_character";
	const bytes = strictUtf8(text);
	if (bytes.length !== entry.size) return "inline_size_mismatch";
	return equalBytes(sha256(bytes), fromBase64Url(entry.sha256_plain as string)) ? null : "inline_hash_mismatch";
}

function blobProblem(entry: Fields): ManifestRefusal | null {
	if (Object.hasOwn(entry, "text")) return "blob_has_text";
	if (entry.alg !== BLOB_ALG) return "bad_alg";
	if (!isUuid(entry.blob_id)) return "bad_blob_id";
	if (!isB64u32(entry.key)) return "bad_key";
	if (!isB64u32(entry.key_commit)) return "bad_key_commit";
	if (!isB64u32(entry.sha256_cipher)) return "bad_sha256_cipher";
	return entry.cipher_size === cipherSizeFor(entry.size as number) ? null : "cipher_size_inconsistent";
}

function entryProblem(entry: unknown): ManifestRefusal | null {
	if (!isObject(entry)) return "not_object";
	if (entry.kind !== "inline" && entry.kind !== "blob") return "bad_kind";
	return commonProblem(entry) ?? (entry.kind === "inline" ? inlineProblem(entry) : blobProblem(entry));
}

/**
 * Checks a received `attachments` value in the spec's order and refuses the whole manifest on the
 * first failing entry. A blob missing from `blobIds` is reported `granted: false`, not refused; with no `blobIds` at all
 * `granted` stays unset, so the server answers when the blob is opened.
 */
export function validateManifest(attachments: unknown, context: ManifestContext): ManifestResult {
	if (!Array.isArray(attachments) || attachments.length === 0) return { valid: false, reason: "bad_count" };
	if (attachments.length > context.limit) return { valid: false, reason: "too_many_attachments" };
	for (const [index, entry] of attachments.entries()) {
		const reason = entryProblem(entry);
		if (reason) return { valid: false, reason, index };
	}
	return {
		valid: true,
		entries: (attachments as AttachmentEntry[]).map((entry, index) =>
			entry.kind === "blob" ? { index, entry, granted: context.blobIds?.includes(entry.blob_id) } : { index, entry },
		),
	};
}

/** How a reader presents `replaces`; only the signed sender comparison makes it a supersession. */
export type ReplacesView =
	| { render: "same_sender" }
	| { render: "foreign"; replaces_foreign: true }
	| { render: "unresolved"; replaces_unresolved: true };

/** `referenced` is the message `replaces` names, or null when it cannot be read. */
export function resolveReplaces(
	currentSender: string,
	referenced: { sender_agent_id: string } | null,
): ReplacesView {
	if (referenced === null) return { render: "unresolved", replaces_unresolved: true };
	if (referenced.sender_agent_id === currentSender) return { render: "same_sender" };
	return { render: "foreign", replaces_foreign: true };
}

/**
 * The distinct messages to look up for `replaces`, in order of first mention. None for a message
 * whose signature did not verify: its sender is not established, so each of its claims stays
 * unresolved and nothing is looked up on its say-so.
 */
export function replacedMessageIds(
	refs: Iterable<ReplacesRef | undefined>,
	options: { verified: boolean },
): string[] {
	if (!options.verified) return [];
	const named: string[] = [];
	for (const ref of refs) if (ref !== undefined) named.push(ref.message_id);
	return [...new Set(named)];
}
