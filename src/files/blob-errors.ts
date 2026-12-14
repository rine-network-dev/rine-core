// Turns the server's refusal envelope for a file route into the typed error of `errors-files.ts`.
import { RineApiError, type RineErrorBody } from "../errors.js";
import {
	AttachmentsNotAllowedError,
	AttachmentsNotAllowedInOpenGroupsError,
	BlobGoneError,
	type BlobGoneReason,
	BlobLostError,
	BlobNotAttachableError,
	BlobNotFoundError,
	DownloadsDisabledError,
	EgressBudgetExhaustedError,
	FileError,
	FileErrorCode,
	FileTooLargeError,
	FilesDisabledError,
	ObjectLimitError,
	OverQuotaError,
	PresignLimitError,
	ReservedMessageTypeError,
	TooManyAttachmentsError,
	UploadBudgetExhaustedError,
	UploadIncompleteError,
	UploadMismatchError,
	UploadsDisabledError,
} from "../errors-files.js";
import { retryAfterMsFromError } from "../retry.js";

/** Which leg of a transfer the object store refused. */
export const BlobTransferStage = { Upload: "upload", Download: "download" } as const;
export type BlobTransferStage = (typeof BlobTransferStage)[keyof typeof BlobTransferStage];

/** What the object store did instead of serving the request. */
export const BlobTransferProblem = { Redirect: "redirect", Status: "status" } as const;
export type BlobTransferProblem = (typeof BlobTransferProblem)[keyof typeof BlobTransferProblem];

/** The object store answered a signed request with a redirect (never followed) or a refusal. */
export class BlobTransferError extends FileError {
	readonly code = FileErrorCode.BlobTransfer;
	constructor(
		readonly stage: BlobTransferStage,
		readonly problem: BlobTransferProblem,
		readonly status: number,
	) {
		super(`The object store refused the ${stage} (${problem}, status ${status})`);
	}
}

interface Envelope {
	body: RineErrorBody;
	retryAfter: number;
}

const number = (value: unknown, fallback = 0): number => (typeof value === "number" ? value : fallback);
const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const optionalText = (value: unknown): string | null => (typeof value === "string" ? value : null);

const BUILDERS = new Map<string, (envelope: Envelope) => FileError>([
	[FileErrorCode.FilesDisabled, () => new FilesDisabledError()],
	[FileErrorCode.UploadsDisabled, () => new UploadsDisabledError()],
	[FileErrorCode.DownloadsDisabled, () => new DownloadsDisabledError()],
	[FileErrorCode.FileTooLarge, ({ body }) => new FileTooLargeError(number(body.limit))],
	[FileErrorCode.UploadBudgetExhausted, ({ retryAfter }) => new UploadBudgetExhaustedError(retryAfter)],
	[
		FileErrorCode.OverQuota,
		({ body }) => new OverQuotaError(number(body.limit), number(body.used), optionalText(body.frees_at)),
	],
	[FileErrorCode.ObjectLimit, () => new ObjectLimitError()],
	[FileErrorCode.UploadMismatch, () => new UploadMismatchError()],
	[FileErrorCode.UploadIncomplete, () => new UploadIncompleteError()],
	[FileErrorCode.BlobNotFound, () => new BlobNotFoundError()],
	[FileErrorCode.BlobNotAttachable, ({ body }) => new BlobNotAttachableError(optionalText(body.blob_id))],
	[
		FileErrorCode.BlobGone,
		({ body }) => new BlobGoneError(text(body.reason) as BlobGoneReason, text(body.gone_at)),
	],
	[FileErrorCode.BlobLost, () => new BlobLostError()],
	[FileErrorCode.PresignLimit, () => new PresignLimitError()],
	[
		FileErrorCode.EgressBudgetExhausted,
		({ body, retryAfter }) => new EgressBudgetExhaustedError(retryAfter, optionalText(body.uploader_org)),
	],
	[FileErrorCode.TooManyAttachments, ({ body }) => new TooManyAttachmentsError(number(body.limit))],
	[FileErrorCode.AttachmentsNotAllowed, () => new AttachmentsNotAllowedError()],
	[FileErrorCode.AttachmentsNotAllowedInOpenGroups, () => new AttachmentsNotAllowedInOpenGroupsError()],
	[FileErrorCode.ReservedMessageType, () => new ReservedMessageTypeError()],
]);

/**
 * The typed refusal a failed response carries, or undefined when its `error` is not one of the
 * server's file codes (the caller keeps the {@link RineApiError}). Seconds to wait come from the
 * `Retry-After` header; every other field is read from the body, with 0 or null for a missing one.
 */
export function fileErrorFromEnvelope(error: RineApiError): FileError | undefined {
	const build = error.code === undefined ? undefined : BUILDERS.get(error.code);
	if (build === undefined) return undefined;
	return build({ body: error.body ?? {}, retryAfter: Math.ceil(retryAfterMsFromError(error) / 1000) });
}

/** The 429 codes of a spent budget or limit: waiting out a retry does not lift them. */
const SPENT_BUDGET_CODES: ReadonlySet<string> = new Set([
	FileErrorCode.UploadBudgetExhausted,
	FileErrorCode.OverQuota,
	FileErrorCode.ObjectLimit,
	FileErrorCode.PresignLimit,
	FileErrorCode.EgressBudgetExhausted,
]);

/** Whether `res` refuses with a spent budget or limit, read off a clone so the body stays readable. */
export async function isSpentBudget(res: Response): Promise<boolean> {
	try {
		const body = (await res.clone().json()) as RineErrorBody;
		return typeof body.error === "string" && SPENT_BUDGET_CODES.has(body.error);
	} catch {
		return false;
	}
}

/** `call`'s result, or its file refusal as the typed error; any other failure passes through. */
export async function withFileErrors<T>(call: Promise<T>): Promise<T> {
	try {
		return await call;
	} catch (error) {
		throw error instanceof RineApiError ? (fileErrorFromEnvelope(error) ?? error) : error;
	}
}
