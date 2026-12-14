// Reading a listing the way a client must: the chain, the signatures, the high-water marks and the
// pending notices. A mark is recorded only from a listing that verified without an alarm, onto its
// newest verified row, and the store never lowers it; a listing below a mark raises a rollback and
// leaves the mark as it was. A full read settles the pending notices its listing can judge.
import { RineApiError } from "../errors.js";
import { getEntry } from "./space-api-entries.js";
import type { EntryLog, VersionRead } from "./space-api-entries-types.js";
import {
	type ListingVerdict,
	type VerifyListingInput,
	type VersionStatus,
	isRollback,
	verifyListing,
} from "./space-chain.js";
import { SpaceChainBrokenError, SpaceRollbackError } from "./space-errors.js";
import { settleNotices } from "./space-notice-ingest.js";
import type { SpaceSession } from "./space-session.js";

export type SignerKeys = VerifyListingInput["keyOf"];

/** An entry's log after the chain check: every row's status, and the alarm if one was raised. */
export interface VerifiedLog {
	rows: VersionRead[];
	verdict: ListingVerdict;
	status: ReadonlyMap<number, VersionStatus>;
}

/**
 * The signing key of each row's author, looked up at that row's own `created_at` (a key must have
 * been valid when it signed), once per distinct author and time, and keyed by the row's version
 * hash. A key the directory cannot vouch for is absent, which makes its row `unverified`, never
 * `verified`.
 */
export async function signerKeys(
	session: SpaceSession,
	rows: readonly VersionRead[],
): Promise<SignerKeys> {
	const found = new Map<string, Uint8Array | undefined>();
	const keys = new Map<string, Uint8Array>();
	for (const row of rows) {
		const asked = `${row.author_kid}\u0000${row.created_at}`;
		if (!found.has(asked)) {
			found.set(asked, await session.host.directory.signingKey(row.author_kid, row.created_at));
		}
		const key = found.get(asked);
		if (key !== undefined) keys.set(row.version_hash, key);
	}
	return (_kid, row) => keys.get(row.version_hash);
}

/** The row to record as the high-water mark: the newest one whose signature verified. */
function newestVerified(
	rows: readonly VersionRead[],
	status: ReadonlyMap<number, VersionStatus>,
): VersionRead | undefined {
	return rows.filter((row) => status.get(row.n) === "verified").at(-1);
}

function verifyLog(
	session: SpaceSession,
	pathTag: string,
	rows: VersionRead[],
	keyOf: SignerKeys,
): VerifiedLog {
	const { space, host } = session;
	const verdict = verifyListing({
		spaceId: space.space_id,
		pathTag,
		rows,
		keyOf,
		highWater: host.state.highWater(space.space_id, pathTag) ?? null,
	});
	if (verdict.alarm === "space_chain_broken") throw new SpaceChainBrokenError();
	if (verdict.alarm === "space_rollback") throw new SpaceRollbackError();
	const status = new Map((verdict.statuses ?? []).map(({ n, status: found }) => [n, found]));
	const { checked, settled } = settleNotices(rows, status, host.state.notices(space.space_id, pathTag));
	if (settled.length > 0) host.state.dropNotices(space.space_id, pathTag, settled);
	if (isRollback(rows, checked)) throw new SpaceRollbackError();
	if (verdict.alarm === null) {
		const head = newestVerified(rows, status);
		if (head !== undefined) {
			host.state.recordHighWater(space.space_id, pathTag, { n: head.n, version_hash: head.version_hash });
		}
	}
	return { rows, verdict, status };
}

/** The log of one entry, empty when the server has none, checked against the chain and the marks. */
export async function readLog(session: SpaceSession, pathTag: string): Promise<VerifiedLog> {
	const { http, groupId } = session.host;
	let log: EntryLog | undefined;
	try {
		log = await getEntry(http, groupId, pathTag, "all", session.host);
	} catch (error) {
		if (!(error instanceof RineApiError && error.status === 404)) throw error;
	}
	const rows = log?.versions ?? [];
	return verifyLog(session, pathTag, rows, await signerKeys(session, rows));
}

/**
 * Another version at the marked `n` is a fork, and a newest version below the mark (`newest`, the
 * default) is a rollback. A version above the mark says nothing here: only a full log, whose chain
 * reaches back to the mark, may move it. A feed of past changes passes `newest: false`, since it
 * rightly lists versions below the mark.
 */
export function enforceMark(
	session: SpaceSession,
	pathTag: string,
	n: number,
	versionHash?: string,
	newest = true,
): void {
	const mark = session.host.state.highWater(session.space.space_id, pathTag);
	if (mark === undefined) return;
	const forked = n === mark.n && versionHash !== undefined && versionHash !== mark.version_hash;
	if (forked || (newest && n < mark.n)) throw new SpaceRollbackError();
}
