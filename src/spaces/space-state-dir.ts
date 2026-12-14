// Space state in a config dir: one small JSON file per space under `<config dir>/spaces/`, written
// atomically (0600) under a cross-process lock, because a CLI call and an MCP server can run on the
// same dir at once. The layout is the Python SDK's (`rine.local_files.space_state`), so either
// stack reads what the other wrote. A file that is there but cannot be read fails closed: it is
// never read as empty and overwritten, because an empty mark set would let a rolled-back entry
// through.
import * as fs from "node:fs";
import { join } from "node:path";
import { ensureDir, writeAtomic } from "../config.js";
import { isAbsentError } from "../errno.js";
import { type FileLockTiming, withFileLockSync } from "../file-lock.js";
import { isCount, isObject } from "../files/manifest-fields.js";
import type { VersionMark } from "./space-chain.js";
import {
	type NoticeMark,
	type RingRecord,
	type SpaceStateStore,
	higherMark,
	withNotice,
	withoutNotices,
} from "./space-state.js";

/** One small read and one atomic write: a holder older than `staleMs` is dead. */
const STATE_LOCK: FileLockTiming = {
	staleMs: 30_000,
	timeoutMs: 10_000,
	pollMs: 50,
};
const SPACE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const STATE_VERSION = 1;

export const SPACE_STATE_UNREADABLE_CODE = "space_state_unreadable";

/** A state file that is there but is not readable space state; move it aside to start fresh. */
export class SpaceStateError extends Error {
	readonly code = SPACE_STATE_UNREADABLE_CODE;

	constructor(message: string) {
		super(message);
		this.name = "SpaceStateError";
	}
}

interface StateFile {
	highWater: Record<string, VersionMark>;
	notices: Record<string, NoticeMark[]>;
	ring: RingRecord | undefined;
}

const unreadable = (path: string): SpaceStateError =>
	new SpaceStateError(
		`${path} is not readable space state; move it aside to start fresh`,
	);

function isMark(value: unknown): value is VersionMark {
	return (
		isObject(value) &&
		isCount(value.n) &&
		typeof value.version_hash === "string"
	);
}

const isNoticeMark = (value: unknown): value is NoticeMark =>
	isMark(value) && typeof (value as Partial<NoticeMark>).author_kid === "string";

const isNoticeList = (value: unknown): boolean =>
	Array.isArray(value) && value.every(isNoticeMark);

/** The stored state; a missing file reads as empty, a present but malformed one throws. */
function readState(path: string): StateFile {
	let text: string;
	try {
		text = fs.readFileSync(path, "utf8");
	} catch (error) {
		if (isAbsentError(error)) return { highWater: {}, notices: {}, ring: undefined };
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw unreadable(path);
	}
	if (!isObject(parsed)) throw unreadable(path);
	const marks = parsed.high_water;
	const notices = parsed.notices ?? {};
	const ring = parsed.ring ?? undefined;
	if (!isObject(marks) || !Object.values(marks).every(isMark)) {
		throw unreadable(path);
	}
	if (!isObject(notices) || !Object.values(notices).every(isNoticeList)) {
		throw unreadable(path);
	}
	if (ring !== undefined && !isObject(ring)) throw unreadable(path);
	return {
		highWater: marks as Record<string, VersionMark>,
		notices: notices as Record<string, NoticeMark[]>,
		ring,
	};
}

function writeState(path: string, state: StateFile): void {
	const body = {
		v: STATE_VERSION,
		high_water: state.highWater,
		...(Object.keys(state.notices).length === 0 ? {} : { notices: state.notices }),
		ring: state.ring ?? null,
	};
	writeAtomic(path, JSON.stringify(body));
}

export class ConfigDirSpaceState implements SpaceStateStore {
	private readonly dir: string;

	/** Keeps space state under `configDir`; nothing is read or made until it is used. */
	constructor(configDir: string) {
		this.dir = join(configDir, "spaces");
	}

	highWater(spaceId: string, pathTag: string): VersionMark | undefined {
		return readState(this.path(spaceId)).highWater[pathTag];
	}

	recordHighWater(spaceId: string, pathTag: string, mark: VersionMark): void {
		this.update(spaceId, (state) => {
			const kept = higherMark(state.highWater[pathTag], mark);
			if (kept !== state.highWater[pathTag]) state.highWater[pathTag] = kept;
		});
	}

	notices(spaceId: string, pathTag: string): readonly NoticeMark[] {
		return readState(this.path(spaceId)).notices[pathTag] ?? [];
	}

	recordNotice(spaceId: string, pathTag: string, notice: NoticeMark): void {
		this.update(spaceId, (state) => {
			state.notices[pathTag] = withNotice(state.notices[pathTag] ?? [], notice);
		});
	}

	dropNotices(spaceId: string, pathTag: string, settled: readonly NoticeMark[]): void {
		this.update(spaceId, (state) => {
			const kept = withoutNotices(state.notices[pathTag] ?? [], settled);
			if (kept.length === 0) delete state.notices[pathTag];
			else state.notices[pathTag] = kept;
		});
	}

	ring(spaceId: string): RingRecord | undefined {
		return readState(this.path(spaceId)).ring;
	}

	storeRing(spaceId: string, ring: RingRecord): void {
		this.update(spaceId, (state) => {
			state.ring = { ...ring };
		});
	}

	/** The state file of a space; an id that is not one plain name never reaches a path. */
	private path(spaceId: string): string {
		if (!SPACE_ID.test(spaceId)) {
			throw new SpaceStateError(`${spaceId} is not a valid space id`);
		}
		return join(this.dir, `${spaceId}.json`);
	}

	private update(spaceId: string, change: (state: StateFile) => void): void {
		const path = this.path(spaceId);
		ensureDir(this.dir);
		withFileLockSync(`${path}.lock`, STATE_LOCK, () => {
			const state = readState(path);
			change(state);
			writeState(path, state);
		});
	}
}
