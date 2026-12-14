// The read verbs: ls, get, log, usage, changes. Each enforces the high-water marks on what the
// server returned; only a full entry log (`get`, `log`) may move a mark.
import { fromBase64Url } from "../crypto/keys.js";
import { decryptBlob } from "../files/blob-crypto.js";
import { fetchBlob } from "../files/blob-api.js";
import { getChanges, getSpaceUsage, listEntries } from "./space-api-entries.js";
import type { ChangesPage, EntryRead, SpaceUsage } from "./space-api-entries-types.js";
import { HOLDS_CONTENT, verifyListing } from "./space-chain.js";
import type { ListingAlarm } from "./space-errors.js";
import { SpaceEntryNotFoundError, SpaceVersionUnavailableError } from "./space-open-errors.js";
import { requireRing, type SpaceSession } from "./space-session.js";
import { pathTag } from "./space-path.js";
import { enforceMark, readLog, signerKeys } from "./space-verify.js";
import {
	type SpaceEntryInfo,
	type SpaceVersionInfo,
	describeVersion,
	requireContent,
} from "./space-view.js";

export interface EntryListing {
	items: SpaceEntryInfo[];
	nextCursor: string | null;
}

export interface EntryHistory {
	pathTag: string;
	versions: SpaceVersionInfo[];
	/** `space_bad_signature` when a forged row is among them; a broken chain or a rollback throws instead. */
	alarm: ListingAlarm | null;
}

export interface FileRead {
	info: SpaceVersionInfo;
	bytes: Uint8Array;
}

/** The entries of the space with their current version. A listing below a mark throws a rollback. */
export async function listSpace(
	session: SpaceSession,
	query: { cursor?: string; limit?: number } = {},
): Promise<EntryListing> {
	const ring = requireRing(session);
	const { http, groupId } = session.host;
	const page = await listEntries(http, groupId, query, session.host);
	for (const item of page.items) enforceMark(session, item.path_tag, item.current.n, item.current.version_hash);
	const keyOf = await signerKeys(
		session,
		page.items.map((item) => item.current),
	);
	const items = page.items.map((item: EntryRead): SpaceEntryInfo => {
		const verdict = verifyListing({
			spaceId: session.space.space_id,
			pathTag: item.path_tag,
			rows: [item.current],
			keyOf,
		});
		const status = verdict.statuses?.[0]?.status ?? "unverified";
		const current = describeVersion(verdict.alarm === null ? ring : undefined, session.space.space_id, item.current, status);
		return {
			pathTag: item.path_tag,
			...(current.meta === undefined ? {} : { path: current.meta.path }),
			deleted: item.deleted,
			current,
			alarm: verdict.alarm,
		};
	});
	return { items, nextCursor: page.next_cursor };
}

/** The log of one entry, every version with its status; throws {@link SpaceEntryNotFoundError} for none. */
export async function logEntry(session: SpaceSession, path: string): Promise<EntryHistory> {
	const ring = requireRing(session);
	const tag = pathTag(ring.pathKey, path);
	const log = await readLog(session, tag);
	if (log.rows.length === 0) throw new SpaceEntryNotFoundError(path);
	return {
		pathTag: tag,
		versions: log.rows.map((row) => describeVersion(ring, session.space.space_id, row, log.status.get(row.n) ?? "unverified")),
		alarm: log.verdict.alarm,
	};
}

/** A version's plaintext: the current one, or `version`. Every integrity check runs before bytes leave. */
export async function readFile(
	session: SpaceSession,
	path: string,
	version?: number,
): Promise<FileRead> {
	const ring = requireRing(session);
	const spaceId = session.space.space_id;
	const tag = pathTag(ring.pathKey, path);
	const log = await readLog(session, tag);
	if (log.rows.length === 0) throw new SpaceEntryNotFoundError(path);
	const n = version ?? log.verdict.currentN;
	const row = log.rows.find((candidate) => candidate.n === n);
	if (row === undefined) {
		const holdsContent = log.rows.some((candidate) => HOLDS_CONTENT.has(candidate.state));
		throw new SpaceVersionUnavailableError(version !== undefined ? "no_such_version" : holdsContent ? "not_verified" : "no_content");
	}
	const status = log.status.get(row.n) ?? "unverified";
	const { meta, content } = requireContent(ring, spaceId, row, status);
	const { http, headers, fetch } = session.host;
	const object = await fetchBlob(http, content.blobId, { cipherSize: content.cipherSize, headers, fetch });
	const bytes = await decryptBlob(object, {
		key: content.fileKey,
		keyCommit: content.keyCommit,
		size: meta.size,
		cipherSize: content.cipherSize,
		sha256Cipher: content.sha256Cipher,
		sha256Plain: fromBase64Url(meta.sha256_plain),
	});
	return { info: describeVersion(ring, spaceId, row, status), bytes };
}

/** What the space holds, by organization and entry. An entry whose newest version is below a mark throws a rollback. */
export async function spaceUsage(session: SpaceSession): Promise<SpaceUsage> {
	const usage = await getSpaceUsage(session.host.http, session.host.groupId, session.host);
	for (const entry of usage.entries) {
		const newest = Math.max(0, ...entry.versions.map((version) => version.n));
		if (newest > 0) enforceMark(session, entry.path_tag, newest);
	}
	return usage;
}

/** The change feed after `since`. A change at a marked `n` with another hash throws a rollback. */
export async function spaceChanges(
	session: SpaceSession,
	query: { since?: number; limit?: number } = {},
): Promise<ChangesPage> {
	const page = await getChanges(session.host.http, session.host.groupId, query, session.host);
	for (const change of page.items) {
		if (change.n !== null) enforceMark(session, change.path_tag, change.n, change.version_hash ?? undefined, false);
	}
	return page;
}
