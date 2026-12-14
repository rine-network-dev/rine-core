// Space crypto: paths, epoch keys, envelopes, version metadata, signatures and chain verification.
export {
	ENC_META_MAX_BYTES,
	metaJson,
	openMeta,
	sealMeta,
	unwrapFileKey,
	wrapFileKey,
} from "./space-meta.js";
export type {
	FileMeta,
	SpaceMeta,
	TombstoneMeta,
	VersionSlot,
} from "./space-meta.js";
export {
	SPACE_CHAIN_BROKEN_CODE,
	SPACE_ENVELOPE_REFUSED_CODE,
	SPACE_META_MISMATCH_CODE,
	SPACE_META_TOO_LARGE_CODE,
	SPACE_PATH_REFUSED_CODE,
	SPACE_ROLLBACK_CODE,
	SpaceChainBrokenError,
	SpaceEnvelopeError,
	SpaceMetaMismatchError,
	SpaceMetaTooLargeError,
	SpaceNoteError,
	SpacePathError,
	SpaceRollbackError,
} from "./space-errors.js";
export type {
	EnvelopeRefusal,
	ListingAlarm,
	MetaMismatchReason,
	PathProblem,
} from "./space-errors.js";
export { openEnvelope } from "./space-envelope-open.js";
export type { OpenEnvelopeInput } from "./space-envelope-open.js";
export {
	envelopePlaintext,
	envelopeSealContext,
	envelopeSigningInput,
	sealEnvelope,
	signEnvelope,
} from "./space-envelope.js";
export type {
	EnvelopeContents,
	EnvelopeEpochKey,
	SealedEnvelope,
} from "./space-envelope.js";
export {
	epochSigningInput,
	epochSubkeys,
	keyCommitment,
	matchesCommitment,
	signEpoch,
	verifyEpochSignature,
} from "./space-keys.js";
export type { EpochSubkeys } from "./space-keys.js";
export {
	pathKeyAttested,
	pathKeyCommitment,
} from "./space-path-commit.js";
export type { PathKeyAttestation } from "./space-path-commit.js";
export {
	PATH_MAX_BYTES,
	PATH_SEGMENT_MAX_BYTES,
	checkPathBinding,
	normalizeSpacePath,
	pathTag,
	requireSpacePath,
} from "./space-path.js";
export type { PathResult } from "./space-path.js";
export { nextLink, verifyListing } from "./space-chain.js";
export type {
	ChainLink,
	ListingVerdict,
	VerifyListingInput,
	VersionMark,
	VersionStatus,
} from "./space-chain.js";
export {
	signVersion,
	verifyRowSignature,
	versionHash,
	versionSigningInput,
} from "./space-version.js";
export type {
	SignedVersion,
	SpaceVersionRow,
	VersionSigningFields,
	VersionState,
} from "./space-version.js";
export {
	ENVELOPE_BATCH_MAX,
	createSpace,
	getSpace,
	getSpaceKeys,
	postEnvelopes,
	postEpoch,
	rejectEnvelopes,
} from "./space-api.js";
export type { SpaceApiOptions } from "./space-api.js";
export {
	ROTATION_REQUIRED_CODE,
	RotationRequiredError,
	SPACE_LIMIT_CODE,
	SPACE_REFUSAL_CODES,
	STALE_EPOCH_CODE,
	SpaceLimitError,
	SpaceRefusedError,
	StaleEpochError,
	VERSION_CONFLICT_CODE,
	VersionConflictError,
	spaceErrorFromEnvelope,
	withSpaceErrors,
} from "./space-api-errors.js";
export type { SpaceApiError, SpaceRefusal } from "./space-api-errors.js";
export type {
	CreateSpaceBody,
	EnvelopeBody,
	EnvelopeCandidate,
	EpochBody,
	EpochRead,
	NewEpochBody,
	OwnEnvelopeBody,
	PendingSeat,
	RejectEnvelopesBody,
	SpaceHistory,
	SpaceKeysRead,
	SpaceRead,
} from "./space-api-types.js";
export {
	getChanges,
	getEntry,
	getSpaceUsage,
	listEntries,
	previewPurge,
	pruneSpace,
	purgeEntry,
	putEntry,
} from "./space-api-entries.js";
export type { WritePrecondition } from "./space-api-entries.js";
export type {
	ChangeRead,
	ChangesPage,
	EntryLog,
	EntryPage,
	EntryRead,
	GroupNoticeBody,
	PruneBody,
	PruneResult,
	PurgeResult,
	SpaceUsage,
	VersionRead,
	WriteVersion,
} from "./space-api-entries-types.js";
export { MemorySpaceState } from "./space-state.js";
export type { NoticeMark, RingRecord, SpaceStateStore } from "./space-state.js";
export {
	ConfigDirSpaceState,
	SPACE_STATE_UNREADABLE_CODE,
	SpaceStateError,
} from "./space-state-dir.js";
export type {
	EncryptionSecrets,
	RingRecipient,
	RingContext,
	RingDirectory,
	RingSelf,
	SpaceRing,
} from "./space-ring.js";
export { CANDIDATES_MAX, loadRing } from "./space-ring-open.js";
export { rotateIfDue, sealToSelf } from "./space-ring-rotate.js";
export { fillPendingEnvelopes } from "./space-ring-fill.js";
export type { FillOutcome } from "./space-ring-fill.js";
export { openSpace } from "./space.js";
export type { OpenSpaceOptions, Space } from "./space.js";
export { SPACE_UPDATE_TYPE, groupNoticeSealer } from "./space-notice.js";
export { ingestSpaceNotice, settleNotices } from "./space-notice-ingest.js";
export type { GroupNoticeOptions, NoticeKind, NoticeSealer, SpaceNotice } from "./space-notice.js";
export { httpRingDirectory, ringSelfFromConfigDir } from "./space-directory.js";
export {
	SPACE_ENTRY_NOT_FOUND_CODE,
	SPACE_KEYS_PENDING_CODE,
	SPACE_VERSION_UNAVAILABLE_CODE,
	SpaceEntryNotFoundError,
	SpaceKeysPendingError,
	SpaceVersionUnavailableError,
} from "./space-open-errors.js";
export type { VersionProblem } from "./space-open-errors.js";
export type { SpaceEntryInfo, SpaceVersionInfo, SpaceUnreadable } from "./space-view.js";
export { entryRow, versionRow } from "./space-rows.js";
export { SPACE_LOG_LIMIT_MAX, checkSpaceLogLimit } from "./space-log-limit.js";
export type { SpaceEntryView, SpaceVersionView } from "./space-rows.js";
export type { EntryHistory, EntryListing, FileRead } from "./space-read.js";
export type { PurgeOutcome, PutOptions, WriteOptions, WriteResult } from "./space-write.js";
export type { PruneOptions } from "./space-manage.js";
