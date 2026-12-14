// Refusals a reader raises on what it received: a blob that fails a decrypt check, a malformed
// manifest, a payload that cannot carry attachments. The server codes are in `errors-files.ts`.
import { FileError, FileErrorCode } from "./errors-files.js";

/** The decrypt-order step a failed blob names, in the order the checks run. */
export type BlobIntegrityStep =
	| "cipher_size"
	| "sha256_cipher"
	| "key_commit"
	| "header"
	| "padded_len"
	| "chunk"
	| "padding"
	| "sha256_plain";

/** Why a received manifest is malformed; `index` is the entry, absent for a whole-array fault. */
export type ManifestRefusal =
	| "bad_count"
	| "too_many_attachments"
	| "not_object"
	| "bad_kind"
	| "bad_name"
	| "bad_media_type"
	| "bad_size"
	| "bad_sha256_plain"
	| "bad_replaces"
	| "inline_text_missing"
	| "forbidden_character"
	| "inline_size_mismatch"
	| "inline_hash_mismatch"
	| "blob_has_text"
	| "bad_alg"
	| "bad_blob_id"
	| "bad_key"
	| "bad_key_commit"
	| "bad_sha256_cipher"
	| "cipher_size_inconsistent";

/** A blob failed a decrypt check; no plaintext was returned. */
export class BlobIntegrityError extends FileError {
	readonly code = FileErrorCode.BlobIntegrity;
	constructor(readonly step: BlobIntegrityStep) {
		super(`The file failed an integrity check (${step})`);
	}
}

/** A received manifest is malformed; readers show "malformed attachments", never part of it. */
export class ManifestInvalidError extends FileError {
	readonly code = FileErrorCode.ManifestInvalid;
	constructor(
		readonly reason: ManifestRefusal,
		readonly index?: number,
	) {
		super(`Malformed attachments (${reason}${index === undefined ? "" : ` at entry ${index}`})`);
	}
}

export class AttachmentsNeedObjectPayloadError extends FileError {
	readonly code = FileErrorCode.AttachmentsNeedObjectPayload;
	constructor() {
		super("Attachments need a payload that is a JSON object");
	}
}

export class AttachmentsKeyReservedError extends FileError {
	readonly code = FileErrorCode.AttachmentsKeyReserved;
	constructor() {
		super("The payload already has an `attachments` key, which is reserved");
	}
}

export class AttachmentsTextNotStringError extends FileError {
	readonly code = FileErrorCode.AttachmentsTextNotString;
	constructor() {
		super("The payload's `text` must be a string to carry attachments");
	}
}

/** The serialized payload passes the inline budget; send the larger file as a blob. */
export class InlineBudgetExceededError extends FileError {
	readonly code = FileErrorCode.InlineBudgetExceeded;
	constructor(
		readonly size: number,
		readonly limit: number,
	) {
		super(`The inline payload is ${size} bytes; the limit is ${limit}`);
	}
}

/** Text with a lone surrogate has no UTF-8 form, so it is refused before any length is taken. */
export class ForbiddenCharacterError extends FileError {
	readonly code = FileErrorCode.ForbiddenCharacter;
	constructor() {
		super("The text holds a lone surrogate and cannot be encoded as UTF-8");
	}
}
