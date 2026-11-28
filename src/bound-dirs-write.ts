// The write side of `bound-dirs.json` (the reader and format are in
// `bound-dirs.ts`). `rine identity new --here`, `bind` and `adopt` record a link
// and `unbind` forgets it. Each write replaces the file atomically (0600) and
// drops every entry whose path is gone or holds another link.
import * as fs from "node:fs";
import { dirname } from "node:path";
import {
	type BoundDir,
	type BoundDirs,
	boundDirKey,
	boundDirsPath,
	inIdentityStore,
	pinOf,
	readBoundDirs,
	snapshotLink,
} from "./bound-dirs.js";
import { ensureDir, writeAtomic } from "./config.js";
import { isAbsentError } from "./errno.js";
import { type FileLockTiming, withFileLockSync } from "./file-lock.js";
import { ProjectDirRefusalCode, refusalText } from "./project-dir-refusal.js";

/** Whether the link `entry` pins may still be at `key`: a deleted or replaced `.rine` is not; one that cannot be looked at (EACCES, EIO, …) may be. */
function stillThere(key: string, entry: BoundDir): boolean {
	try {
		const stat = fs.lstatSync(key, { bigint: true });
		return stat.dev.toString() === entry.dev && stat.ino.toString() === entry.ino;
	} catch (error) {
		return !isAbsentError(error);
	}
}

/** A writer holds the lock only across one read and one write of a small file. */
const BOUND_DIRS_LOCK: FileLockTiming = { staleMs: 5_000, timeoutMs: 10_000, pollMs: 50 };

/**
 * Read the registry, change it with `change` (undefined leaves it as it is) and
 * write it, holding its lock, so a run in another process never drops an entry
 * this one adds.
 */
function updateBoundDirs(change: (dirs: BoundDirs) => BoundDirs | undefined): void {
	const path = boundDirsPath();
	ensureDir(dirname(path));
	withFileLockSync(`${path}.lock`, BOUND_DIRS_LOCK, () => {
		const next = change(readBoundDirs());
		if (next === undefined) return;
		const live = Object.fromEntries(Object.entries(next).filter(([key, entry]) => stillThere(key, entry)));
		writeAtomic(path, `${JSON.stringify({ dirs: live }, null, 2)}\n`);
	});
}

/**
 * Record the link `dotRine` as bound where it is now. It must point at a direct
 * child of the identity store, the only kind of `.rine` the walk adopts; a real
 * folder is refused.
 */
export function recordBoundDir(dotRine: string): void {
	const snapshot = snapshotLink(dotRine);
	const refuse = (code: typeof ProjectDirRefusalCode.NotLinked | typeof ProjectDirRefusalCode.NotInStore) => {
		throw new Error(`Refusing to bind ${dotRine}: ${refusalText(code)}.`);
	};
	if (!snapshot.entry.isSymbolicLink()) return refuse(ProjectDirRefusalCode.NotLinked);
	if (!inIdentityStore(snapshot.real)) return refuse(ProjectDirRefusalCode.NotInStore);
	const entry = pinOf(snapshot);
	updateBoundDirs((dirs) => ({ ...dirs, [snapshot.key]: entry }));
}

/** Forget the binding at `dotRine`'s location, whether or not anything is still there. */
export function forgetBoundDir(dotRine: string): void {
	const key = boundDirKey(dotRine);
	updateBoundDirs((dirs) =>
		key in dirs ? Object.fromEntries(Object.entries(dirs).filter(([at]) => at !== key)) : undefined,
	);
}
