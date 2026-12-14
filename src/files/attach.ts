// Sending and reading attachments: from the files a caller hands over to the manifest, `blob_ids`
// and payload a send carries, and from a received manifest entry back to its bytes. The kind of
// each entry is decided first (attach-plan.ts) and uploads happen after.
import { fromBase64Url, toBase64Url } from "../crypto/keys.js";
import { BlobNotFoundError } from "../errors-files.js";
import type { HttpClient } from "../http.js";
import { type Prepared, blobEntry, plan } from "./attach-plan.js";
import type { AttachSource } from "./attach-plan.js";
import { type StoreOptions, fetchBlob, uploadBlob } from "./blob-api.js";
import { decryptBlob, encryptBlob } from "./blob-crypto.js";
import { BlobPurpose } from "./blob-types.js";
import type { ValidatedEntry } from "./manifest.js";
import { strictUtf8 } from "./manifest-names.js";
import { attachToPayload, payloadSchemaFor } from "./manifest-payload.js";
import type { AttachmentEntry, BlobEntry } from "./manifest-types.js";
import { ManifestInvalidError } from "../errors-files-reader.js";

export type { AttachInput, AttachSource } from "./attach-plan.js";

export interface BuildAttachmentsOptions extends StoreOptions {
	/** The payload the attachments join. Defaults to `{}`, whose `text` becomes the fallback line. */
	payload?: unknown;
}

export interface BuiltAttachments {
	/** The payload to seal: the caller's, with the fallback line and the manifest. */
	payload: Record<string, unknown>;
	entries: AttachmentEntry[];
	/** The cleartext `blob_ids` of the send, one per distinct blob. */
	blobIds: string[];
	/** The envelope `payload_schema`, set only when a blob is attached. */
	payloadSchema: string | null;
}

/** The cleartext body fields a send with attachments adds to the message. */
export interface AttachPostFields {
	blob_ids?: string[];
	payload_schema?: string;
}

/** The post fields for `built`: `blob_ids` only when a blob is attached, and its `payload_schema`. */
export function attachPostFields(built: Pick<BuiltAttachments, "blobIds" | "payloadSchema">): AttachPostFields {
	return {
		...(built.blobIds.length > 0 ? { blob_ids: built.blobIds } : {}),
		...(built.payloadSchema === null ? {} : { payload_schema: built.payloadSchema }),
	};
}

/** What a reader holds of a received message: its manifest, validated against its `blob_ids`. */
export interface ReceivedAttachments {
	readonly attachments: readonly ValidatedEntry[];
}

async function uploadAttachment(http: HttpClient, item: Prepared, options: StoreOptions): Promise<BlobEntry> {
	const sealed = await encryptBlob(item.bytes);
	const committed = await uploadBlob(http, { purpose: BlobPurpose.Attachment, object: sealed.object }, options);
	return blobEntry(item, {
		blob_id: committed.blob_id,
		key: toBase64Url(sealed.key),
		key_commit: toBase64Url(sealed.keyCommit),
		sha256_cipher: toBase64Url(sealed.sha256Cipher),
	});
}

/**
 * The manifest, `blob_ids` and payload for a send. Text files go inline while the inline budget
 * holds, everything else is sealed and uploaded as a blob; a received entry is forwarded as it
 * is, with no upload. Refuses before any upload when a name, a media type or the payload is
 * unusable (`ManifestInvalidError`, `InlineBudgetExceededError`, the payload-shape errors).
 */
export async function buildAttachments(
	http: HttpClient,
	sources: readonly AttachSource[],
	options: BuildAttachmentsOptions = {},
): Promise<BuiltAttachments> {
	if (sources.length === 0) throw new ManifestInvalidError("bad_count");
	const payload = options.payload ?? {};
	const entries: AttachmentEntry[] = [];
	for (const step of plan(sources, payload)) {
		entries.push("entry" in step ? step.entry : await uploadAttachment(http, step.upload, options));
	}
	const blobIds = [...new Set(entries.flatMap((entry) => (entry.kind === "blob" ? [entry.blob_id] : [])))];
	return { payload: attachToPayload(payload, entries), entries, blobIds, payloadSchema: payloadSchemaFor(blobIds) };
}

/**
 * The plaintext of attachment `index` of a received message. A blob the message's `blob_ids`
 * does not list was never granted and is not fetched. The blob is opened in the spec's order,
 * so a wrong size, hash or key throws `BlobIntegrityError` and no partial plaintext is returned.
 */
export async function readAttachment(
	http: HttpClient,
	message: ReceivedAttachments,
	index: number,
	options: StoreOptions = {},
): Promise<Uint8Array> {
	const found = message.attachments.find((candidate) => candidate.index === index);
	if (found === undefined) throw new RangeError(`The message has no attachment ${index}`);
	const { entry } = found;
	if (entry.kind === "inline") return strictUtf8(entry.text);
	if (found.granted === false) throw new BlobNotFoundError();
	const object = await fetchBlob(http, entry.blob_id, { ...options, cipherSize: entry.cipher_size });
	return decryptBlob(object, {
		key: fromBase64Url(entry.key),
		keyCommit: fromBase64Url(entry.key_commit),
		size: entry.size,
		cipherSize: entry.cipher_size,
		sha256Cipher: fromBase64Url(entry.sha256_cipher),
		sha256Plain: fromBase64Url(entry.sha256_plain),
	});
}
