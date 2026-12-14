// Which local file a send may attach: inside the working directory or a configured
// root after every symlink is resolved, a regular file, and nothing on the hard denylist.
import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { isErrno } from "../errno.js";
import { realOrSelf } from "../identity-record.js";
import { configDenyDirs, deniedComponentReason, insideDenyDir } from "./attach-deny.js";
import { AttachPathRefusal, AttachPathRefusedError } from "./attach-refusal.js";
import {
	explicitAttachRoots,
	holdingRoot,
	isBroadRoot,
	judgedComponents,
	realRoots,
} from "./attach-scope.js";

/** The file a path resolved to, as the check saw it. Read it with `readAttachFile`, never by path. */
export interface ResolvedAttachPath {
	/** The real path: no symlink left in it. */
	readonly path: string;
	readonly size: number;
	readonly dev: bigint;
	readonly ino: bigint;
}

export interface ResolveAttachOptions {
	/** The directories an attachment may come from: see `attachRoots`. */
	readonly roots: readonly string[];
	/** The roots the user named in `RINE_ATTACH_ROOTS`; always honoured. Defaults to that variable. */
	readonly explicitRoots?: readonly string[];
	/** The home folder the dot and name rules count from. Defaults to the user's. */
	readonly home?: string;
	/** What a relative path is relative to. Defaults to the process cwd. */
	readonly cwd?: string;
	/** Dirs a file may never come from. Defaults to {@link configDenyDirs}. */
	readonly denyDirs?: readonly string[];
}

function refuse(reason: AttachPathRefusal): never {
	throw new AttachPathRefusedError(reason);
}

/** Runs a file call, turning its failure into the refusal that says why the path cannot be used. */
function looked<T>(look: () => T): T {
	try {
		return look();
	} catch (error) {
		return refuse(
			isErrno(error, "ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG")
				? AttachPathRefusal.NotFound
				: AttachPathRefusal.Unreadable,
		);
	}
}

/**
 * The file `input` names, if it may be attached. The real path is what is judged: every symlink
 * is resolved (a `..` after a symlink is read the way the kernel reads it) before containment,
 * the denylist and the file type are checked. Refuses with {@link AttachPathRefusedError}, in
 * this order: empty or NUL, missing or unreadable, outside the roots, a working directory that is
 * too broad, config dir, dot component, denied name, forbidden character, not a regular file,
 * hard linked. The denylist is applied to the real path and to the spelling the caller used, so
 * a link cannot launder a name either way. Nothing is opened.
 */
export function resolveAttachPath(
	input: string,
	options: ResolveAttachOptions,
): ResolvedAttachPath {
	if (input === "") refuse(AttachPathRefusal.EmptyPath);
	if (input.includes("\0")) refuse(AttachPathRefusal.NulByte);
	const cwd = resolve(options.cwd ?? process.cwd());
	const written = isAbsolute(input) ? input : cwd + sep + input;
	const real = looked(() => fs.realpathSync.native(written));
	const lexical = resolve(cwd, input);
	const home = resolve(options.home ?? homedir());
	const realHome = realOrSelf(home);
	const explicit = (options.explicitRoots ?? explicitAttachRoots()).map((root) => resolve(root));
	const realRoot = holdingRoot(real, realRoots(options.roots));
	const lexicalRoot = holdingRoot(lexical, options.roots.map((root) => resolve(root)));
	if (realRoot === undefined) {
		refuse(lexicalRoot === undefined ? AttachPathRefusal.OutsideRoots : AttachPathRefusal.SymlinkEscape);
	}
	const realExplicit = realRoots(explicit);
	if (holdingRoot(real, realExplicit) === undefined && isBroadRoot(realRoot, realHome)) {
		refuse(AttachPathRefusal.CwdTooBroad);
	}
	if (insideDenyDir([real, lexical], options.denyDirs ?? configDenyDirs(cwd))) {
		refuse(AttachPathRefusal.ConfigDir);
	}
	const reason = deniedComponentReason([
		...judgedComponents(real, realRoot, realExplicit, realHome),
		...(lexicalRoot === undefined
			? [basename(lexical)]
			: judgedComponents(lexical, lexicalRoot, explicit, home)),
	]);
	if (reason !== undefined) refuse(reason);
	const stat = looked(() => fs.statSync(real, { bigint: true }));
	if (!stat.isFile()) refuse(AttachPathRefusal.NotRegularFile);
	if (stat.nlink > 1n) refuse(AttachPathRefusal.HardLinked);
	return { path: real, size: Number(stat.size), dev: stat.dev, ino: stat.ino };
}
