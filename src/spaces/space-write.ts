// The write verbs: put, rm, restore, purge. Each reads the entry's log, chains the new version from its
// head, signs it and sends it with its notice. A call that passed no `ifVersion` says "whatever is
// current", so a lost race (a newer epoch, a rotation due, another writer) is retried once from a
// fresh session; with an `ifVersion` the refusal is the caller's to read.
import { toBase64Url } from "../crypto/keys.js";
import { BlobPurpose } from "../files/blob-types.js";
import { uploadBlob } from "../files/blob-api.js";
import { encryptBlob } from "../files/blob-crypto.js";
import { previewPurge, purgeEntry, putEntry } from "./space-api-entries.js";
import type { PurgeResult, WriteVersion } from "./space-api-entries-types.js";
import type { WritePrecondition } from "./space-api-entries.js";
import { RotationRequiredError, StaleEpochError, VersionConflictError } from "./space-api-errors.js";
import { nextLink } from "./space-chain.js";
import type { SpaceMeta } from "./space-meta.js";
import { SpaceEntryNotFoundError, SpaceVersionUnavailableError } from "./space-open-errors.js";
import { pathTag, requireSpacePath } from "./space-path.js";
import { checkPut } from "./space-put-check.js";
import { type Draft, signDraft } from "./space-sign.js";
import { type SpaceHost, type SpaceSession, openSession, requireRing } from "./space-session.js";
import { type VerifiedLog, readLog } from "./space-verify.js";
import { type Content, requireContent } from "./space-view.js";
import type { SpaceRing } from "./space-ring.js";

export interface WriteOptions {
	/** The version the caller based the write on; 0 means the entry must not exist yet. */
	ifVersion?: number;
	note?: string;
}

export interface PutOptions extends WriteOptions {
	/** The file name shown to readers; the last segment of the path when absent. */
	name?: string;
	mediaType?: string;
}

/** The version a write created. */
export interface WriteResult {
	n: number;
	versionHash: string;
}

export interface PurgeOutcome extends WriteResult {
	purged: PurgeResult;
}

const isLostRace = (error: unknown): boolean =>
	error instanceof StaleEpochError || error instanceof RotationRequiredError || error instanceof VersionConflictError;

/** `run`, and once more when it lost a race and the caller named no version to base the write on. */
async function withOneRetry<T>(ifVersion: number | undefined, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (ifVersion !== undefined || !isLostRace(error)) throw error;
		return run();
	}
}

function preconditionFor(ifVersion: number | undefined, log: VerifiedLog, headN: number): WritePrecondition {
	if (ifVersion === 0 || (ifVersion === undefined && log.rows.length === 0)) return { type: "create" };
	return { type: "match", n: ifVersion ?? headN };
}

interface Attempt<T> {
	ifVersion: number | undefined;
	path: string;
	/** The draft to sign, from the entry's verified log; may refuse with a typed error. */
	draft(session: SpaceSession, ring: SpaceRing, log: VerifiedLog): Draft;
	send(session: SpaceSession, tag: string, precondition: WritePrecondition, body: WriteVersion): Promise<T>;
}

async function mutate<T>(host: SpaceHost, attempt: Attempt<T>): Promise<{ sent: T } & WriteResult> {
	return withOneRetry(attempt.ifVersion, async () => {
		const session = await openSession(host);
		const ring = requireRing(session);
		const tag = pathTag(ring.pathKey, attempt.path);
		const log = await readLog(session, tag);
		const link = nextLink(log.rows);
		const signed = signDraft(session, ring, tag, link, attempt.draft(session, ring, log));
		const precondition = preconditionFor(attempt.ifVersion, log, link.n - 1);
		const sent = await host.sealNotice(signed.notice, (post) =>
			attempt.send(session, tag, precondition, signed.body(post)),
		);
		const mark = { n: link.n, version_hash: signed.notice.version_hash };
		host.state.recordHighWater(session.space.space_id, tag, mark);
		return { sent, n: mark.n, versionHash: mark.version_hash };
	});
}

const sendPut = (session: SpaceSession, tag: string, precondition: WritePrecondition, body: WriteVersion) =>
	putEntry(session.host.http, session.host.groupId, tag, precondition, body, session.host);

/** Encrypts and uploads `bytes` as the entry's next version. */
export async function putFile(
	host: SpaceHost,
	path: string,
	bytes: Uint8Array,
	options: PutOptions = {},
): Promise<WriteResult> {
	const checked = checkPut(path, bytes.length, options);
	const blob = await encryptBlob(bytes);
	const { blob_id } = await uploadBlob(
		host.http,
		{ purpose: BlobPurpose.Space, object: blob.object, groupId: host.groupId },
		host,
	);
	const content: Omit<Content, "cipherSize"> = { blobId: blob_id, sha256Cipher: blob.sha256Cipher, keyCommit: blob.keyCommit, fileKey: blob.key };
	const meta: SpaceMeta = { ...checked, sha256_plain: toBase64Url(blob.sha256Plain) };
	const { n, versionHash } = await mutate(host, {
		ifVersion: options.ifVersion,
		path: checked.path,
		draft: () => ({ kind: "write", meta, content }),
		send: sendPut,
	});
	return { n, versionHash };
}

/** Writes a delete tombstone over the entry; its versions stay until pruned or purged. */
export async function removeFile(host: SpaceHost, path: string, options: WriteOptions = {}): Promise<WriteResult> {
	const normal = requireSpacePath(path);
	const { n, versionHash } = await mutate(host, {
		ifVersion: options.ifVersion,
		path: normal,
		draft: (_session, _ring, log) => {
			if (log.rows.length === 0) throw new SpaceEntryNotFoundError(path);
			return {
				kind: "delete",
				meta: { path: normal, deleted: true, ...(options.note === undefined ? {} : { note: options.note }) },
			};
		},
		send: sendPut,
	});
	return { n, versionHash };
}

/** Writes version `n` of the entry again as its newest, over the same blob. */
export async function restoreFile(
	host: SpaceHost,
	path: string,
	n: number,
	options: WriteOptions = {},
): Promise<WriteResult> {
	const normal = requireSpacePath(path);
	const result = await mutate(host, {
		ifVersion: options.ifVersion,
		path: normal,
		draft: (session, ring, log) => {
			const row = log.rows.find((candidate) => candidate.n === n);
			if (row === undefined) throw new SpaceVersionUnavailableError("no_such_version");
			const { meta, content } = requireContent(ring, session.space.space_id, row, log.status.get(n) ?? "unverified");
			return { kind: "restore", meta: options.note === undefined ? meta : { ...meta, note: options.note }, content };
		},
		send: sendPut,
	});
	return { n: result.n, versionHash: result.versionHash };
}

/** What purging the entry would free; nothing is written. */
export async function previewPurgeFile(host: SpaceHost, path: string): Promise<PurgeResult> {
	const session = await openSession(host);
	return previewPurge(host.http, host.groupId, pathTag(requireRing(session).pathKey, path), host);
}

/** Irreversibly destroys every version of the entry, leaving a signed tombstone. */
export async function purgeFile(host: SpaceHost, path: string, options: { note?: string } = {}): Promise<PurgeOutcome> {
	const normal = requireSpacePath(path);
	const { sent, n, versionHash } = await mutate(host, {
		ifVersion: undefined,
		path: normal,
		draft: (_session, _ring, log) => {
			if (log.rows.length === 0) throw new SpaceEntryNotFoundError(path);
			return { kind: "purge", meta: { path: normal, deleted: true, ...(options.note === undefined ? {} : { note: options.note }) } };
		},
		send: (session, tag, _precondition, body) => purgeEntry(host.http, host.groupId, tag, body, session.host),
	});
	return { n, versionHash, purged: sent };
}
