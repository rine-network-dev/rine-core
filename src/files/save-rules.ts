// Saving a received attachment to disk. Saving is always an explicit act, never part
// of receiving. A file is created private (0600, no exec bit), never over an existing one, and
// never through a symlink; the Python twin is `rine.local_files.save_rules`.
import * as fs from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { isErrno } from "../errno.js";
import { configDenyDirs, insideDenyDir } from "./attach-deny.js";
import { AttachPathRefusedError } from "./attach-refusal.js";
import { BadFileNameError, sanitizeName } from "./file-names.js";
import {
	type PathSpelling,
	type SaveDirPolicy,
	realSpelling,
	saveDirRefusal,
	writtenSpelling,
} from "./save-dir.js";
import { SaveRefusal, SaveRefusedError } from "./save-refusal.js";
import { type SaveSlot, type SpaceSaveSlot, safeSaveName, withSuffix } from "./save-names.js";
import { plannedPath, plannedSpelling } from "./save-real-target.js";

/** What one agent's default attachments folder may hold: 1 GB. */
export const LOCAL_CAP_BYTES = 1024 ** 3;
/** The numbered variants of a name tried before giving up: `name`, `name-2`, ... */
export const MAX_SAVE_ATTEMPTS = 1000;

const OPEN_FOR_READ = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const CREATE_NEW =
	fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);

export interface SaveOptions {
	/** Who chose the directory and what confines it. Defaults to an agent's choice with `attachRoots()`. */
	readonly dirPolicy?: SaveDirPolicy;
	/**
	 * The most the directory may hold once this file is in it. Defaults to {@link LOCAL_CAP_BYTES},
	 * which is right for an agent's own default directory; `null` is for a directory the user named.
	 */
	readonly localCapBytes?: number | null;
	/** Dirs nothing is saved into. Defaults to {@link configDenyDirs}. */
	readonly denyDirs?: readonly string[];
}

export interface SavedAttachment {
	readonly path: string;
	/** False when the same bytes were already saved under this name and nothing was written. */
	readonly created: boolean;
}

/**
 * `$XDG_DATA_HOME/rine/attachments/<handle>/`, falling back to `~/.local/share` when
 * `XDG_DATA_HOME` is unset, empty or not absolute. The handle is sanitized into one folder name.
 */
export function defaultSaveDir(
	agentHandle: string,
	env: NodeJS.ProcessEnv = process.env,
	home: string = homedir(),
): string {
	const data = env.XDG_DATA_HOME;
	const base = data !== undefined && isAbsolute(data) ? data : join(home, ".local", "share");
	try {
		return join(base, "rine", "attachments", sanitizeName(agentHandle));
	} catch (error) {
		throw error instanceof BadFileNameError ? new SaveRefusedError(SaveRefusal.BadName) : error;
	}
}

function denyDirsOrRefuse(options: SaveOptions): readonly string[] {
	if (options.denyDirs !== undefined) return options.denyDirs;
	try {
		return configDenyDirs(process.cwd());
	} catch (error) {
		throw error instanceof AttachPathRefusedError
			? new SaveRefusedError(SaveRefusal.ConfigDirUnresolved)
			: error;
	}
}

/** Refuses `path`, spelled as `spell` spells it, when it is denied or the save-dir policy forbids it. */
function refuseDir(path: string, options: SaveOptions, denyDirs: readonly string[], spell: PathSpelling): void {
	if (insideDenyDir([path], denyDirs)) throw new SaveRefusedError(SaveRefusal.DirDenied);
	const refusal = saveDirRefusal(path, options.dirPolicy ?? {}, spell);
	if (refusal !== undefined) throw new SaveRefusedError(refusal);
}

/**
 * The real path of `dir`, made (private) if missing; refuses a file, a config dir or a place the
 * policy forbids, before creating anything as written and again once every symlink is resolved.
 */
async function ensureSaveDir(
	dir: string,
	denyDirs: readonly string[],
	options: SaveOptions,
): Promise<string> {
	refuseDir(resolve(dir), options, denyDirs, writtenSpelling);
	try {
		const planned = plannedPath(dir);
		refuseDir(planned, options, denyDirs, plannedSpelling);
		await fs.promises.mkdir(planned, { recursive: true, mode: 0o700 });
		const real = await fs.promises.realpath(planned);
		refuseDir(real, options, denyDirs, realSpelling);
		if (!(await fs.promises.stat(real)).isDirectory()) {
			throw new SaveRefusedError(SaveRefusal.DirNotDirectory);
		}
		return real;
	} catch (error) {
		if (isErrno(error, "EEXIST", "ENOTDIR")) throw new SaveRefusedError(SaveRefusal.DirNotDirectory);
		throw error;
	}
}

async function bytesUsed(dir: string): Promise<number> {
	let used = 0;
	for (const entry of await fs.promises.readdir(dir)) {
		const stat = await fs.promises.lstat(join(dir, entry)).catch(() => undefined);
		if (stat?.isFile()) used += stat.size;
	}
	return used;
}

type Occupant = "free" | "same" | "taken";

/** What is at `target`: nothing, a regular file holding exactly `bytes`, or something else. */
async function occupantOf(target: string, bytes: Uint8Array): Promise<Occupant> {
	const stat = await fs.promises.lstat(target).catch((error: unknown) => {
		if (isErrno(error, "ENOENT")) return undefined;
		throw error;
	});
	if (stat === undefined) return "free";
	if (!stat.isFile() || stat.size !== bytes.length) return "taken";
	try {
		const handle = await fs.promises.open(target, OPEN_FOR_READ);
		try {
			return Buffer.from(await handle.readFile()).equals(bytes) ? "same" : "taken";
		} finally {
			await handle.close();
		}
	} catch {
		return "taken";
	}
}

/** Creates `target` exclusively; false when something appeared there first. */
async function createExclusive(target: string, bytes: Uint8Array): Promise<boolean> {
	let handle: fs.promises.FileHandle;
	try {
		handle = await fs.promises.open(target, CREATE_NEW, 0o600);
	} catch (error) {
		if (isErrno(error, "EEXIST", "ELOOP")) return false;
		throw error;
	}
	try {
		await handle.writeFile(bytes);
	} catch (error) {
		await fs.promises.rm(target, { force: true });
		throw error;
	} finally {
		await handle.close();
	}
	return true;
}

/**
 * Saves `bytes`, attachment `slot` of a message named `name` by its sender, into `dir`. The file
 * name comes from {@link safeSaveName}, so a sender's name never reaches the disk as written.
 * The same bytes already saved under that name are reported, not saved again; other bytes under
 * it go to `-2`, `-3`, ... and never over a file, a symlink or a folder already there. Refuses
 * with {@link SaveRefusedError} before writing anything.
 */
export async function saveAttachmentFile(
	dir: string,
	slot: SaveSlot | SpaceSaveSlot,
	name: string,
	bytes: Uint8Array,
	options: SaveOptions = {},
): Promise<SavedAttachment> {
	const fileName = safeSaveName(slot, name);
	const real = await ensureSaveDir(dir, denyDirsOrRefuse(options), options);
	const cap = options.localCapBytes === undefined ? LOCAL_CAP_BYTES : options.localCapBytes;
	for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt++) {
		const target = join(real, withSuffix(fileName, attempt));
		const occupant = await occupantOf(target, bytes);
		if (occupant === "same") return { path: target, created: false };
		if (occupant === "taken") continue;
		if (cap !== null && (await bytesUsed(real)) + bytes.length > cap) {
			throw new SaveRefusedError(SaveRefusal.LocalCapExceeded);
		}
		if (await createExclusive(target, bytes)) return { path: target, created: true };
	}
	throw new SaveRefusedError(SaveRefusal.NoFreeName);
}
