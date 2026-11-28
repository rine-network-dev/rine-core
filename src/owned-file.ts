// A small file this user owns, read without trusting what sits at its path: a
// planted directory, FIFO, symlink to `/dev/zero` or someone else's file is
// refused before a byte is read, and the read stops at a cap. The Python twin is
// `rine._owned_file`.
import * as fs from "node:fs";
import { errnoCode, isAbsentError, isErrno, isPermissionError } from "./errno.js";

/** Whether the current user owns what `stat` describes; true where there is no uid (Windows). */
export function ownedByUs(stat: { uid: number }): boolean {
	return process.getuid === undefined || stat.uid === process.getuid();
}

const GROUP_OR_WORLD_WRITE = 0o022;

/** Whether what `stat` describes is writable by its group or by others. */
export function writableByOthers(stat: { mode: number }): boolean {
	return (stat.mode & GROUP_OR_WORLD_WRITE) !== 0;
}

/**
 * A file at the path that is not a regular file this user owns, is too large, or cannot be read.
 * `unreadable` is set when the read was refused for lack of permission (`EACCES`, `EPERM`).
 */
export class OwnedFileError extends Error {
	constructor(readonly path: string, readonly reason: string, readonly unreadable = false) {
		super(`${path}: ${reason}`);
		this.name = "OwnedFileError";
	}
}

/**
 * Whether `error` says its path leads nowhere: gone, looping, through a non-folder,
 * or no longer a link. The Python twin is `rine._owned_file.LEADS_NOWHERE`.
 */
export const leadsNowhere = (error: unknown): boolean =>
	isErrno(error, "ENOENT", "ELOOP", "ENOTDIR", "EINVAL");

/** The {@link OwnedFileError} for a failed file call on `path`. */
function failed(path: string, error: unknown): OwnedFileError {
	return new OwnedFileError(path, errnoCode(error) ?? String(error), isPermissionError(error));
}

/** Whether a symlink at the path itself is refused (a file in a project tree) or followed (the user's own config). */
export const SymlinkPolicy = { Refuse: "refuse", Follow: "follow" } as const;
export type SymlinkPolicy = (typeof SymlinkPolicy)[keyof typeof SymlinkPolicy];

/**
 * The bytes of `path`, or undefined when nothing is there (a missing file, or a
 * path component that is a file). It must be a regular file this user owns, at
 * most `maxBytes` long; anything else, and any read error, throws {@link OwnedFileError}.
 * With {@link SymlinkPolicy.Follow} a symlink is judged by what it points at.
 */
export function readOwnedFile(
	path: string,
	maxBytes: number,
	links: SymlinkPolicy = SymlinkPolicy.Refuse,
): Buffer | undefined {
	const follow = links === SymlinkPolicy.Follow;
	let entry: fs.Stats;
	try {
		entry = follow ? fs.statSync(path) : fs.lstatSync(path);
	} catch (error) {
		if (isAbsentError(error)) return undefined;
		throw failed(path, error);
	}
	if (!entry.isFile()) throw new OwnedFileError(path, "not a regular file");
	if (!ownedByUs(entry)) throw new OwnedFileError(path, "owned by another user");
	if (entry.size > maxBytes) throw new OwnedFileError(path, `larger than ${maxBytes} bytes`);
	let fd: number;
	try {
		const noFollow = follow ? 0 : fs.constants.O_NOFOLLOW;
		fd = fs.openSync(path, fs.constants.O_RDONLY | noFollow | fs.constants.O_NONBLOCK);
	} catch (error) {
		throw failed(path, error);
	}
	try {
		const buffer = Buffer.alloc(maxBytes + 1);
		const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
		if (read > maxBytes) throw new OwnedFileError(path, `larger than ${maxBytes} bytes`);
		return buffer.subarray(0, read);
	} catch (error) {
		if (error instanceof OwnedFileError) throw error;
		throw failed(path, error);
	} finally {
		fs.closeSync(fd);
	}
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/** {@link readOwnedFile} parsed as strict UTF-8 JSON; bad bytes or bad JSON throw {@link OwnedFileError}. */
export function readOwnedJson(
	path: string,
	maxBytes: number,
	links: SymlinkPolicy = SymlinkPolicy.Refuse,
): unknown {
	const bytes = readOwnedFile(path, maxBytes, links);
	if (bytes === undefined) return undefined;
	let text: string;
	try {
		text = strictUtf8.decode(bytes);
	} catch {
		throw new OwnedFileError(path, "not UTF-8");
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new OwnedFileError(path, "not JSON");
	}
}

/**
 * {@link readOwnedJson} for a caller with an error of its own: an {@link OwnedFileError}
 * is rethrown as `wrap(path, reason)`, any other error as it is.
 */
export function readOwnedJsonAs(
	path: string,
	maxBytes: number,
	wrap: (path: string, reason: string, unreadable: boolean) => Error,
	links: SymlinkPolicy = SymlinkPolicy.Refuse,
): unknown {
	try {
		return readOwnedJson(path, maxBytes, links);
	} catch (error) {
		if (error instanceof OwnedFileError) throw wrap(path, error.reason, error.unreadable);
		throw error;
	}
}
