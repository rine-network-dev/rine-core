// Where local files may come from or go to: the roots, and which part of a path the dot and name
// rules judge. Shared by attaching a file and saving one; the Python twin is `local_files/_scope.py`.
import * as fs from "node:fs";
import { delimiter, isAbsolute, resolve } from "node:path";
import { componentsBelow, isWithin } from "./attach-deny.js";

/** The env var naming extra workspace roots, joined with the platform path delimiter. */
export const ATTACH_ROOTS_ENV = "RINE_ATTACH_ROOTS";

/**
 * The roots the user named in `RINE_ATTACH_ROOTS`: every absolute entry (a relative or empty
 * one names no one place), without repeats. These are always honoured, whatever they hold.
 */
export function explicitAttachRoots(env: NodeJS.ProcessEnv = process.env): string[] {
	const named = (env[ATTACH_ROOTS_ENV] ?? "")
		.split(delimiter)
		.filter((entry) => entry !== "" && isAbsolute(entry))
		.map((entry) => resolve(entry));
	return [...new Set(named)];
}

/** The roots an attachment may come from: `cwd`, then the explicit roots, without repeats. */
export function attachRoots(
	cwd: string = process.cwd(),
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	return [...new Set([resolve(cwd), ...explicitAttachRoots(env)])];
}

/** The root of `roots` that holds `path`, preferring the longest, or undefined. */
export function holdingRoot(path: string, roots: readonly string[]): string | undefined {
	return roots
		.filter((root) => isWithin(path, root))
		.sort((a, b) => b.length - a.length)[0];
}

/** The real paths of the roots that exist. */
export function realRoots(roots: readonly string[]): string[] {
	return roots.flatMap((root) => {
		try {
			return [fs.realpathSync.native(root)];
		} catch {
			return [];
		}
	});
}

/**
 * Whether an implicit root (the working directory) holds the whole home folder: `/`, a parent
 * of home, or home itself. Such a root confines nothing a user would call private.
 */
export function isBroadRoot(root: string, home: string): boolean {
	return isWithin(home, root);
}

/**
 * The components of `path` that the dot and name rules judge, `root` being the root that holds
 * it. Inside an explicit root only what is below that root counts: the user chose the root.
 * Otherwise every component below the home folder counts, so a working directory of `~/.ssh`
 * or `~/.config` gives no free pass; a root outside home is judged below itself.
 */
export function judgedComponents(
	path: string,
	root: string,
	explicitRoots: readonly string[],
	home: string,
): string[] {
	const explicit = holdingRoot(path, explicitRoots);
	if (explicit !== undefined) return componentsBelow(path, explicit);
	return componentsBelow(path, isWithin(root, home) ? home : root);
}
