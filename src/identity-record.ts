// The read side of `<configDir>/identity.json`: where a config dir was made, and
// the non-secret hint naming its org's owner dir. It holds paths and a handle,
// never a key. It touches no other module but `owned-file.ts`, so the config-dir
// walk can use it.
import * as fs from "node:fs";
import { isAbsolute, join } from "node:path";
import { SymlinkPolicy, readOwnedJsonAs } from "./owned-file.js";

/** The non-secret file that marks a config dir as one `rine identity new` made. */
export const IDENTITY_FILE = "identity.json";

/** The longest `identity.json` that is read; a larger one is refused unread. */
export const MAX_IDENTITY_BYTES = 64 * 1024;

export interface IdentityFile {
	/** The dir's real path when it was created or adopted (informational: a copy elsewhere no longer matches it). */
	home: string;
	/** The owner dir holding this identity's org root (a path, never a secret). */
	owner_dir?: string;
	handle?: string;
	created_at: string;
}

/** An `identity.json` that is present but not one this code wrote; `unreadable` when permission to read it was refused. */
export class IdentityFileError extends Error {
	constructor(path: string, reason: string, readonly unreadable = false) {
		super(`Unreadable ${path}: ${reason}`);
		this.name = "IdentityFileError";
	}
}

/** `path` with every symlink resolved, or `path` itself when it cannot be. */
export function realOrSelf(path: string): string {
	try {
		return fs.realpathSync(path);
	} catch {
		return path;
	}
}

function parseIdentity(path: string, value: unknown): IdentityFile {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new IdentityFileError(path, "not a JSON object");
	}
	const { home, owner_dir, handle, created_at } = value as Record<string, unknown>;
	if (typeof home !== "string" || !isAbsolute(home)) {
		throw new IdentityFileError(path, "home must be an absolute path");
	}
	if (typeof created_at !== "string") {
		throw new IdentityFileError(path, "created_at must be a string");
	}
	if (owner_dir !== undefined && (typeof owner_dir !== "string" || !isAbsolute(owner_dir))) {
		throw new IdentityFileError(path, "owner_dir must be an absolute path");
	}
	if (handle !== undefined && typeof handle !== "string") {
		throw new IdentityFileError(path, "handle must be a string");
	}
	return {
		home,
		created_at,
		...(owner_dir !== undefined && { owner_dir }),
		...(handle !== undefined && { handle }),
	};
}

function readIdentityAt(configDir: string, links: SymlinkPolicy): IdentityFile | undefined {
	const path = join(configDir, IDENTITY_FILE);
	const value = readOwnedJsonAs(path, MAX_IDENTITY_BYTES, (p, reason, unreadable) => new IdentityFileError(p, reason, unreadable), links);
	return value === undefined ? undefined : parseIdentity(path, value);
}

/**
 * The dir's `identity.json`, or undefined when it has none. It must be a regular
 * file this user owns (a symlink, as dotfile managers write, is followed), at
 * most {@link MAX_IDENTITY_BYTES}, strict UTF-8 JSON in the shape this code
 * writes; anything else throws {@link IdentityFileError}.
 */
export function readIdentityFile(configDir: string): IdentityFile | undefined {
	return readIdentityAt(configDir, SymlinkPolicy.Follow);
}

/**
 * {@link readIdentityFile} for a project `.rine` the walk found: the file itself
 * must not be a symlink, because the tree that holds it is not the user's config.
 */
export function readProjectIdentityFile(configDir: string): IdentityFile | undefined {
	return readIdentityAt(configDir, SymlinkPolicy.Refuse);
}

/**
 * {@link readIdentityFile} (or `read`, for a project `.rine`: {@link readProjectIdentityFile}) read
 * leniently: a file that cannot be used names nothing, so a command that only
 * wants a hint or a notice never fails on one.
 */
export function readIdentityLoosely(
	configDir: string,
	read: (dir: string) => IdentityFile | undefined = readIdentityFile,
): IdentityFile | undefined {
	try {
		return read(configDir);
	} catch (error) {
		if (error instanceof IdentityFileError) return undefined;
		throw error;
	}
}

/** The `home` `identity` recorded, when it is not `realDir`, the real path of the dir that holds it. */
export function copiedFromOf(realDir: string, identity: IdentityFile): string | undefined {
	return realDir === identity.home ? undefined : identity.home;
}

/**
 * Where this dir was copied from, when it is a copy: its real path is not the
 * `home` it recorded. A symlinked `.rine` resolves to its store, which is its
 * home, so a bound dir is never a copy. Undefined without an `identity.json`.
 */
export function checkIdentityCopy(configDir: string): { copiedFrom: string } | undefined {
	const identity = readIdentityFile(configDir);
	const copiedFrom = identity === undefined ? undefined : copiedFromOf(fs.realpathSync(configDir), identity);
	return copiedFrom === undefined ? undefined : { copiedFrom };
}
