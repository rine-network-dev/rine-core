// Typed refusals of blob upload, download, quota, attachments on a send, and the blob and manifest
// checks a reader runs. The server codes are the `error` strings of its envelope
// (`rine.core.file_errors.FileErrorCode`); the rest are raised here. Space codes: `spaces/space-errors.ts`.

export const FileErrorCode = {
	FilesDisabled: "files_disabled",
	UploadsDisabled: "uploads_disabled",
	DownloadsDisabled: "downloads_disabled",
	FileTooLarge: "file_too_large",
	UploadBudgetExhausted: "upload_budget_exhausted",
	OverQuota: "over_quota",
	ObjectLimit: "object_limit",
	UploadMismatch: "upload_mismatch",
	UploadIncomplete: "upload_incomplete",
	BlobNotFound: "blob_not_found",
	BlobNotAttachable: "blob_not_attachable",
	BlobGone: "blob_gone",
	BlobLost: "blob_lost",
	PresignLimit: "presign_limit",
	EgressBudgetExhausted: "egress_budget_exhausted",
	TooManyAttachments: "too_many_attachments",
	AttachmentsNotAllowed: "attachments_not_allowed",
	AttachmentsNotAllowedInOpenGroups: "attachments_not_allowed_in_open_groups",
	ReservedMessageType: "reserved_message_type",
	BlobIntegrity: "blob_integrity",
	ManifestInvalid: "manifest_invalid",
	AttachmentsNeedObjectPayload: "attachments_need_object_payload",
	AttachmentsKeyReserved: "attachments_key_reserved",
	AttachmentsTextNotString: "attachments_text_not_string",
	InlineBudgetExceeded: "inline_budget_exceeded",
	ForbiddenCharacter: "forbidden_character",
	BlobTransfer: "blob_transfer",
} as const;
export type FileErrorCode = (typeof FileErrorCode)[keyof typeof FileErrorCode];

/** Why a blob left the store, as the `blob_gone` body names it. */
export type BlobGoneReason =
	| "expired"
	| "purged"
	| "pruned"
	| "erased"
	| "taken_down"
	| "unreferenced";

/** Base of every refusal here; branch on `code`, never on the message. */
export abstract class FileError extends Error {
	abstract readonly code: FileErrorCode;

	constructor(message: string) {
		super(message);
		this.name = new.target.name;
	}
}

export class FilesDisabledError extends FileError {
	readonly code = FileErrorCode.FilesDisabled;
	constructor() {
		super("Files are not enabled on this server");
	}
}

export class UploadsDisabledError extends FileError {
	readonly code = FileErrorCode.UploadsDisabled;
	constructor() {
		super("Uploads are disabled");
	}
}

export class DownloadsDisabledError extends FileError {
	readonly code = FileErrorCode.DownloadsDisabled;
	constructor() {
		super("Downloads are disabled");
	}
}

/** `limit` is the largest sealed (padded, encrypted) object the tier takes, not a plaintext size. */
export class FileTooLargeError extends FileError {
	readonly code = FileErrorCode.FileTooLarge;
	constructor(readonly limit: number) {
		super(`The file is larger than this tier takes (limit ${limit} bytes once encrypted)`);
	}
}

/** `retryAfter` is the seconds to the next UTC midnight. */
export class UploadBudgetExhaustedError extends FileError {
	readonly code = FileErrorCode.UploadBudgetExhausted;
	constructor(readonly retryAfter: number) {
		super("The daily upload budget is exhausted");
	}
}

/** `freesAt` is when the org's earliest stored file expires, or null when none does. */
export class OverQuotaError extends FileError {
	readonly code = FileErrorCode.OverQuota;
	constructor(
		readonly limit: number,
		readonly used: number,
		readonly freesAt: string | null,
	) {
		super("The file storage of this organization is full");
	}
}

export class ObjectLimitError extends FileError {
	readonly code = FileErrorCode.ObjectLimit;
	constructor() {
		super("The organization holds the most stored files its tier allows");
	}
}

export class UploadMismatchError extends FileError {
	readonly code = FileErrorCode.UploadMismatch;
	constructor() {
		super("The uploaded object does not match the declared size");
	}
}

export class UploadIncompleteError extends FileError {
	readonly code = FileErrorCode.UploadIncomplete;
	constructor() {
		super("The object has not been uploaded");
	}
}

export class BlobNotFoundError extends FileError {
	readonly code = FileErrorCode.BlobNotFound;
	constructor() {
		super("Blob not found");
	}
}

export class BlobNotAttachableError extends FileError {
	readonly code = FileErrorCode.BlobNotAttachable;
	constructor(readonly blobId: string | null = null) {
		super("The blob cannot be attached here");
	}
}

export class BlobGoneError extends FileError {
	readonly code = FileErrorCode.BlobGone;
	constructor(
		readonly reason: BlobGoneReason,
		readonly goneAt: string,
	) {
		super(`The blob has been deleted (${reason})`);
	}
}

export class BlobLostError extends FileError {
	readonly code = FileErrorCode.BlobLost;
	constructor() {
		super("The blob's object is missing from the store");
	}
}

export class PresignLimitError extends FileError {
	readonly code = FileErrorCode.PresignLimit;
	constructor() {
		super("Too many download links minted for this blob today");
	}
}

/** `uploaderOrg` is set when one uploader's share of the budget is spent, not the whole budget. */
export class EgressBudgetExhaustedError extends FileError {
	readonly code = FileErrorCode.EgressBudgetExhausted;
	constructor(
		readonly retryAfter: number,
		readonly uploaderOrg: string | null = null,
	) {
		super("The daily download budget is exhausted");
	}
}

export class TooManyAttachmentsError extends FileError {
	readonly code = FileErrorCode.TooManyAttachments;
	constructor(readonly limit: number) {
		super(`Too many attachments on one message (limit ${limit})`);
	}
}

export class AttachmentsNotAllowedError extends FileError {
	readonly code = FileErrorCode.AttachmentsNotAllowed;
	constructor() {
		super("This message cannot carry attachments");
	}
}

export class AttachmentsNotAllowedInOpenGroupsError extends FileError {
	readonly code = FileErrorCode.AttachmentsNotAllowedInOpenGroups;
	constructor() {
		super("Attachments are not allowed in open groups");
	}
}

export class ReservedMessageTypeError extends FileError {
	readonly code = FileErrorCode.ReservedMessageType;
	constructor() {
		super("This message type is reserved");
	}
}
