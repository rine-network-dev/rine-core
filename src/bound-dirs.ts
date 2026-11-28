// The read side of `bound-dirs.json`, the per-user registry of the project `.rine`
// links this user made, bound or adopted. A project's identity always lives in the
// identity store, which no repository writes; the project holds only a `.rine` link
// to it. A tree cannot prove its own binding (it can ship any link), so the binding
// lives in the global config dir. An entry is keyed by where the `.rine` is and pins
// the link there (`dev`/`ino`) and the store entry it points at, so a link swapped
// in or repointed later does not match. The writer is `bound-dirs-write.ts`; the
// Python twin is `rine._bound_dirs`.
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { globalConfigDir, identityStoreDir } from "./config-location.js";
import { realOrSelf } from "./identity-record.js";
import { leadsNowhere, readOwnedJsonAs } from "./owned-file.js";

export const BOUND_DIRS_FILE = "bound-dirs.json";

/** The longest registry that is read. */
const MAX_BOUND_DIRS_BYTES = 1024 * 1024;

/** One registry entry: a `.rine` link. `dev`/`ino` are decimal strings, so no 64-bit inode loses precision. */
export interface BoundDir {
	dev: string;
	ino: string;
	/** The identity-store entry the link points at. */
	store_entry: string;
}

/** The registry: bound links by {@link boundDirKey}. */
export type BoundDirs = Record<string, BoundDir>;

/** A registry that is present but not one this code wrote. */
export class BoundDirsError extends Error {
	constructor(path: string, reason: string) {
		super(`Unreadable ${path}: ${reason}. Repair or remove it, then bind again.`);
		this.name = "BoundDirsError";
	}
}

export function boundDirsPath(): string {
	return join(globalConfigDir(), BOUND_DIRS_FILE);
}

/** Where a `.rine` entry is: the real path of the dir holding it, plus its own name. */
export function boundDirKey(dotRine: string): string {
	return join(fs.realpathSync(dirname(dotRine)), basename(dotRine));
}

/**
 * One look at a `.rine`, taken once: every later step of a check reads this, never the path
 * again, so a link swapped after the look cannot change what the check decided from.
 */
export interface LinkSnapshot {
	/** The `.rine` itself (`lstat`). */
	entry: fs.BigIntStats;
	/** What it points at (`stat`); the `.rine` itself when it is not a link. */
	target: fs.BigIntStats;
	/** The `.rine` with every link resolved: for an accepted link the store entry, where its files are read. */
	real: string;
	/** Where the registry keys it ({@link boundDirKey}). */
	key: string;
}

/** Look at `dotRine`: `lstat`, `stat` of its target and one `realpath` of it and of the dir holding it. */
export function snapshotLink(dotRine: string): LinkSnapshot {
	const entry = fs.lstatSync(dotRine, { bigint: true });
	const target = entry.isSymbolicLink() ? fs.statSync(dotRine, { bigint: true }) : entry;
	return { entry, target, real: fs.realpathSync(dotRine), key: boundDirKey(dotRine) };
}

/** Whether `real`, a resolved `.rine`, is a direct child of the identity store, the only place the walk adopts one. */
export function inIdentityStore(real: string): boolean {
	return dirname(real) === realOrSelf(identityStoreDir());
}

/** Whether the link `dotRine` points at a direct child of the identity store. */
export function linksIntoStore(dotRine: string): boolean {
	return inIdentityStore(fs.realpathSync(dotRine));
}

/**
 * The prefix of the store entries that hold one project's own identity (made by
 * `identity new --here` or adopted from a folder). A plain name is a slug, which
 * cannot hold a `.`, so `identity new <name>` and `bind <name>` never reach one.
 */
export const PROJECT_ENTRY_PREFIX = "project.";

/**
 * Whether the link `link` points at a project's own identity in the store. `rine identity unbind`
 * and `bind` leave such a `.rine` alone, and the refusal of a bound one says so in its advice.
 */
export function linksToProjectEntry(link: string): boolean {
	try {
		return linksIntoStore(link) && basename(fs.realpathSync(link)).startsWith(PROJECT_ENTRY_PREFIX);
	} catch (error) {
		// A dangling, looping or broken-path link holds no identity of the project's own.
		if (leadsNowhere(error)) return false;
		throw error;
	}
}

/** What a registry entry pins for the link `snapshot` saw: the link there (`dev`/`ino`) and the store entry it reaches. */
export function pinOf(snapshot: LinkSnapshot): BoundDir {
	return {
		dev: snapshot.entry.dev.toString(),
		ino: snapshot.entry.ino.toString(),
		store_entry: basename(snapshot.real),
	};
}

/** The entry `value` holds, or undefined when it is not one this code wrote (it then binds nothing). */
function parseEntry(value: unknown): BoundDir | undefined {
	const { dev, ino, store_entry } = (value ?? {}) as Record<string, unknown>;
	const decimal = (v: unknown) => typeof v === "string" && /^\d+$/.test(v);
	if (!decimal(dev) || !decimal(ino) || typeof store_entry !== "string") return undefined;
	return { dev: dev as string, ino: ino as string, store_entry };
}

/**
 * The registry; a missing one is empty, and an entry not in the shape this code
 * writes is skipped. A file that is unsafe, unreadable or has no `dirs` object
 * throws {@link BoundDirsError}.
 */
export function readBoundDirs(): BoundDirs {
	const path = boundDirsPath();
	const value = readOwnedJsonAs(path, MAX_BOUND_DIRS_BYTES, (p, reason) => new BoundDirsError(p, reason));
	if (value === undefined) return {};
	const dirs = (value as { dirs?: unknown } | null)?.dirs;
	if (typeof dirs !== "object" || dirs === null || Array.isArray(dirs)) {
		throw new BoundDirsError(path, "no dirs object");
	}
	const entries: BoundDirs = {};
	for (const [key, raw] of Object.entries(dirs)) {
		const entry = parseEntry(raw);
		if (entry !== undefined) entries[key] = entry;
	}
	return entries;
}

/** Whether two pins name the same link and the same store entry. */
export const samePin = (a: BoundDir, b: BoundDir) => a.dev === b.dev && a.ino === b.ino && a.store_entry === b.store_entry;

/** Whether the place `at` still holds the link `recorded` pins; one that is gone or holds another link does not. */
function stillHolds(at: string, recorded: BoundDir): boolean {
	try {
		return samePin(recorded, pinOf(snapshotLink(at)));
	} catch {
		return false;
	}
}

/** Code-point order (UTF-8 byte order), the order Python's `sorted` gives the twin. */
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * The first other location, in code-point order, where the store entry the link
 * `snapshot` saw points at is bound and the bound link still stands.
 */
export function boundElsewhere(dirs: BoundDirs, snapshot: LinkSnapshot): string | undefined {
	const { key } = snapshot;
	const entry = basename(snapshot.real);
	return Object.keys(dirs)
		.sort(byCodePoint)
		.find((at) => {
			const recorded = dirs[at];
			return at !== key && recorded?.store_entry === entry && stillHolds(at, recorded);
		});
}
