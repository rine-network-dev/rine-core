// The attachment manifest as it sits in the signed, sealed payload's `attachments` array.

export const BLOB_ALG = "rine.v1.blob";
export const ATTACHMENTS_SCHEMA = "https://rine.network/schemas/v1/attachments.json";
/** The serialized payload (text and every entry) may not pass this many UTF-8 bytes. */
export const INLINE_PAYLOAD_MAX = 49_152;
/** One text file goes inline only up to this size. */
export const INLINE_ENTRY_MAX = 32_768;

/** An earlier message and the zero-based manifest index this entry supersedes. */
export interface ReplacesRef {
	message_id: string;
	index: number;
}

interface EntryFields {
	name: string;
	media_type: string;
	/** Plaintext bytes. */
	size: number;
	/** b64u SHA-256 of the plaintext. */
	sha256_plain: string;
	replaces?: ReplacesRef;
}

export interface InlineEntry extends EntryFields {
	kind: "inline";
	text: string;
}

export interface BlobEntry extends EntryFields {
	kind: "blob";
	blob_id: string;
	alg: typeof BLOB_ALG;
	cipher_size: number;
	/** b64u SHA-256 of the exact uploaded object. */
	sha256_cipher: string;
	/** b64u, 32 bytes. */
	key: string;
	/** b64u, 32 bytes. */
	key_commit: string;
}

export type AttachmentEntry = InlineEntry | BlobEntry;
