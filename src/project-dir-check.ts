// Whether a project `.rine/` found by the config-dir walk may be adopted. A cloned
// or unpacked repository can ship one, `identity.json` and all; adopting it would
// make the agent act as whoever it names. A project's identity lives in the store,
// which no tree writes, so a `.rine` is adopted only as a link into the store that
// the per-user registry (`bound-dirs.ts`) says this user made, bound or adopted.
import * as fs from "node:fs";
import { join } from "node:path";
import { isPermissionError } from "./errno.js";
import {
	BoundDirsError,
	type BoundDirs,
	type LinkSnapshot,
	boundDirKey,
	boundElsewhere,
	inIdentityStore,
	pinOf,
	readBoundDirs,
	samePin,
	snapshotLink,
} from "./bound-dirs.js";
import { PROFILES_FILE } from "./config-location.js";
import { IdentityFileError, copiedFromOf, readProjectIdentityFile } from "./identity-record.js";
import { leadsNowhere, ownedByUs, writableByOthers } from "./owned-file.js";
import { describeProjectDirIdentity, projectDirIdentity, stripControl } from "./project-dir-identity.js";
import {
	ADOPT_COMMAND,
	type PinDetails,
	ProjectDirRefusalCode,
	ProjectDirRefusedError,
	type RefusedProjectDir,
	refusalText,
} from "./project-dir-refusal.js";

/** The registry, or {@link ProjectDirRefusedError} for `candidate` when it cannot be read: no `.rine` can then be told as bound. */
function registryOrRefuse(candidate: string): BoundDirs {
	try {
		return readBoundDirs();
	} catch (error) {
		if (error instanceof BoundDirsError) {
			throw new ProjectDirRefusedError(refusal(candidate, ProjectDirRefusalCode.RegistryUnreadable));
		}
		throw error;
	}
}

/**
 * Whether the registry binds `candidate`, a `.rine` that is there as an entry: a bound link
 * whose store entry is gone, or that loops, still counts, because the user made it. Throws
 * when the registry cannot be read ({@link registryOrRefuse}).
 */
export function isBoundEntry(candidate: string): boolean {
	try {
		fs.lstatSync(candidate);
	} catch (error) {
		if (leadsNowhere(error)) return false;
		throw error;
	}
	return registryOrRefuse(candidate)[boundDirKey(candidate)] !== undefined;
}

/** What a refusal may add to its code: where the folder was copied from, or where its store entry is also bound. */
interface Provenance {
	copiedFrom?: string;
	alsoBoundAt?: string;
}

/** A code whose sentence needs no detail. */
type PlainCode = Exclude<ProjectDirRefusalCode, typeof ProjectDirRefusalCode.PinMismatch>;

function refusal(dir: string, code: PlainCode, { copiedFrom, alsoBoundAt }: Provenance = {}): RefusedProjectDir {
	return {
		dir,
		code,
		reason: refusalText(code),
		...(copiedFrom !== undefined && { copied_from: stripControl(copiedFrom) }),
		...(alsoBoundAt !== undefined && { also_bound_at: stripControl(alsoBoundAt) }),
	};
}

/**
 * Why `candidate` (a `.rine` that holds `profiles.json`) must not be adopted, or
 * the real path of the store entry it was accepted as, which is where its files
 * are read and written. One snapshot of the candidate is taken ({@link snapshotLink})
 * and every step reads it, files included, which are read under its real path and
 * never through the link. The checks, first failure wins: it and what it points at
 * must be owned by the current user and not writable by its group or others; it must
 * hold an `identity.json` {@link readProjectIdentityFile} accepts; it must be a link
 * (a real folder is refused) to a direct child of the identity store; and the
 * registry must list it, as the same link to the same store entry.
 *
 * A candidate the registry binds that fails a check, any candidate this user
 * cannot read, and any candidate when the registry cannot be read, throws
 * {@link ProjectDirRefusedError}: walking past it would swap who the process acts as. Any other refusal is returned. A candidate gone, looping or
 * turned into a file mid-check throws an error {@link leadsNowhere} names, unless the
 * registry binds it: a bound `.rine` still there as a link or a file, but with its store
 * entry gone, looping, or without `profiles.json`, is refused as having no identity.
 */
export function checkProjectDir(candidate: string): RefusedProjectDir | string {
	try {
		return judge(candidate);
	} catch (error) {
		if (isPermissionError(error) || (error instanceof IdentityFileError && error.unreadable)) {
			throw new ProjectDirRefusedError(refusal(candidate, ProjectDirRefusalCode.Unreadable));
		}
		throw error;
	}
}

/**
 * {@link snapshotLink}, except that a link the registry binds and that leads nowhere
 * (its store entry is gone, or it loops) is refused: no identity is left there.
 */
function lookAt(candidate: string): LinkSnapshot {
	try {
		return snapshotLink(candidate);
	} catch (error) {
		if (leadsNowhere(error) && isBoundEntry(candidate)) {
			throw new ProjectDirRefusedError(refusal(candidate, ProjectDirRefusalCode.NoIdentity));
		}
		throw error;
	}
}

/** Whether `real`, a resolved `.rine`, still holds `profiles.json`: a missing or looping link holds none. */
function holdsProfilesAt(real: string): boolean {
	try {
		fs.statSync(join(real, PROFILES_FILE));
		return true;
	} catch (error) {
		if (leadsNowhere(error)) return false;
		throw error;
	}
}

function judge(candidate: string): RefusedProjectDir | string {
	const snapshot = lookAt(candidate);
	const dirs = registryOrRefuse(candidate);
	const bound = dirs[snapshot.key];
	const settle = (refused: RefusedProjectDir): RefusedProjectDir => {
		if (bound !== undefined) throw new ProjectDirRefusedError(refused);
		return refused;
	};
	const refuse = (code: PlainCode, provenance?: Provenance) => settle(refusal(candidate, code, provenance));
	if (!ownedByUs({ uid: Number(snapshot.entry.uid) }) || !ownedByUs({ uid: Number(snapshot.target.uid) })) {
		return refuse(ProjectDirRefusalCode.ForeignOwner);
	}
	if (writableByOthers({ mode: Number(snapshot.target.mode) })) return refuse(ProjectDirRefusalCode.Writable);
	let copiedFrom: string | undefined;
	try {
		const identity = readProjectIdentityFile(snapshot.real);
		if (identity === undefined) return refuse(ProjectDirRefusalCode.NoIdentity);
		copiedFrom = copiedFromOf(snapshot.real, identity);
	} catch (error) {
		if (error instanceof IdentityFileError && !error.unreadable) return refuse(ProjectDirRefusalCode.BadIdentity);
		throw error;
	}
	if (!holdsProfilesAt(snapshot.real)) return refuse(ProjectDirRefusalCode.NoIdentity, { copiedFrom });
	if (!snapshot.entry.isSymbolicLink()) return refuse(ProjectDirRefusalCode.NotLinked, { copiedFrom });
	if (!inIdentityStore(snapshot.real)) return refuse(ProjectDirRefusalCode.NotInStore, { copiedFrom });
	if (bound === undefined) {
		return refuse(ProjectDirRefusalCode.NotBound, { copiedFrom, alsoBoundAt: boundElsewhere(dirs, snapshot) });
	}
	const now = pinOf(snapshot);
	if (!samePin(bound, now)) {
		const pins: PinDetails = { boundTo: bound.store_entry, linksTo: now.store_entry };
		return settle({
			dir: candidate,
			code: ProjectDirRefusalCode.PinMismatch,
			reason: refusalText(ProjectDirRefusalCode.PinMismatch, pins),
			bound_to: stripControl(pins.boundTo),
			...(copiedFrom !== undefined && { copied_from: stripControl(copiedFrom) }),
		});
	}
	return snapshot.real;
}

const noticed = new Set<string>();

/** Say once per process, on stderr, that a project dir was skipped, why, who it names and how to adopt it. */
export function noticeRefusedProjectDir(refused: RefusedProjectDir): void {
	const copied =
		(refused.copied_from === undefined ? "" : ` (it was copied from ${refused.copied_from})`) +
		(refused.also_bound_at === undefined ? "" : ` (the identity it links to is also bound at ${refused.also_bound_at})`);
	const names = describeProjectDirIdentity(projectDirIdentity(refused.dir));
	const advice = ` If you made it, run \`${ADOPT_COMMAND} --confirm <handle>\`; do not adopt a folder you did not create.`;
	const line = `rine: ignoring the project config dir ${refused.dir}: ${refused.reason}${copied}. It names ${names}.${advice}`;
	if (noticed.has(line)) return;
	noticed.add(line);
	process.stderr.write(`${line}\n`);
}
