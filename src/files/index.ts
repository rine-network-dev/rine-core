// What a client may do with a local file: attach it, and save a received one.
export {
	ATTACH_PATH_REFUSED_CODE,
	AttachPathRefusal,
	AttachPathRefusedError,
} from "./attach-refusal.js";
export { ATTACH_ROOTS_ENV, attachRoots, explicitAttachRoots } from "./attach-scope.js";
export { resolveAttachPath } from "./attach-path.js";
export type { ResolveAttachOptions, ResolvedAttachPath } from "./attach-path.js";
export { configDenyDirs } from "./attach-deny.js";
export { readAttachFile } from "./attach-read.js";
export {
	BadFileNameError,
	MAX_NAME_BYTES,
	MAX_NAME_CHARS,
	sanitizeName,
} from "./file-names.js";
export { messageShort, safeSaveName, spaceShort } from "./save-names.js";
export type { SaveSlot, SpaceSaveSlot } from "./save-names.js";
export {
	ATTACH_SAVE_REFUSED_CODE,
	SaveRefusal,
	SaveRefusedError,
} from "./save-refusal.js";
export { SaveDirChooser } from "./save-dir.js";
export type { SaveDirPolicy } from "./save-dir.js";
export {
	LOCAL_CAP_BYTES,
	defaultSaveDir,
	saveAttachmentFile,
} from "./save-rules.js";
export type { SaveOptions, SavedAttachment } from "./save-rules.js";
export * from "../errors-files.js";
export * from "../errors-files-reader.js";
export {
	CHUNK_SIZE,
	HEADER_LEN,
	TAG_LEN,
	chunkCount,
	cipherSizeFor,
	encodeHeader,
	paddedLength,
	parseHeader,
} from "./blob-format.js";
export { blobKeyCommit, decryptBlob, encryptBlob } from "./blob-crypto.js";
export type { BlobExpectation, EncryptedBlob } from "./blob-crypto.js";
export {
	NOTE_MAX_CHARS,
	hasLoneSurrogate,
	mediaTypeProblem,
	nameProblem,
	noteProblem,
	senderName,
	strictUtf8,
} from "./manifest-names.js";
export type { MediaTypeProblem, NameProblem, NoteProblem } from "./manifest-names.js";
export { parseIntegerJson, parseIntegerJsonBytes } from "./integer-json.js";
export * from "./manifest.js";
export {
	assertInlineBudget,
	attachToPayload,
	attachmentsDigest,
	fallbackLine,
	formatSize,
	payloadSchemaFor,
	pickEntryKind,
	stripFallback,
} from "./manifest-payload.js";
export { BlobPurpose } from "./blob-types.js";
export type {
	BlobCommitted,
	BlobCreated,
	BlobPage,
	BlobPresign,
	BlobRow,
	BlobSpaceRef,
	BlobState,
	BlobUploadRequest,
	FilesUsage,
	ListBlobsOptions,
	MessageBlobRef,
} from "./blob-types.js";
export {
	BlobTransferError,
	BlobTransferProblem,
	BlobTransferStage,
	fileErrorFromEnvelope,
	withFileErrors,
} from "./blob-errors.js";
export { fetchBlob, filesUsage, listBlobs, presignBlob, uploadBlob } from "./blob-api.js";
export type { FetchBlobOptions, StoreOptions, UploadBlobInput } from "./blob-api.js";
export { attachPostFields, buildAttachments, readAttachment } from "./attach.js";
export { buildReport } from "./report.js";
export type { MessageReport, ReportOptions, ReportedMessage } from "./report.js";
export type {
	AttachInput,
	AttachPostFields,
	AttachSource,
	BuildAttachmentsOptions,
	BuiltAttachments,
	ReceivedAttachments,
} from "./attach.js";
export { plan as planAttachments } from "./attach-plan.js";
export type { Planned } from "./attach-plan.js";
export { RECEIVE_ATTACHMENT_LIMIT, attachmentsFromPayload, attachmentsFromPlaintext } from "./receive.js";
export type { MalformedAttachments, ReceivedManifest } from "./receive.js";
