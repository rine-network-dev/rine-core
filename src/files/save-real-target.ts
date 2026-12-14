// Where a save directory would really land, worked out before anything is created.
import * as fs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isErrno } from "../errno.js";
import type { PathSpelling } from "./save-dir.js";
import { SaveRefusal, SaveRefusedError } from "./save-refusal.js";

/**
 * `path` with every symlink in its existing part resolved and the parts that do not exist yet
 * appended as written, which is where `mkdir -p` would end up. A part that exists but cannot be
 * resolved (a dangling link) is refused, because `mkdir -p` could create something at its target.
 */
export function plannedPath(path: string): string {
	const written = resolve(path);
	const missing: string[] = [];
	for (let probe = written; ; probe = dirname(probe)) {
		try {
			return join(fs.realpathSync(probe), ...missing);
		} catch (error) {
			if (!isErrno(error, "ENOENT") || fs.lstatSync(probe, { throwIfNoEntry: false }) !== undefined) {
				throw isErrno(error, "ENOENT") ? new SaveRefusedError(SaveRefusal.DirNotDirectory) : error;
			}
			if (dirname(probe) === probe) return written;
			missing.unshift(basename(probe));
		}
	}
}

/** {@link plannedPath} as a spelling for the policy's own paths (roots, home, default dir), which never fails. */
export const plannedSpelling: PathSpelling = (path) => {
	try {
		return plannedPath(path);
	} catch {
		return resolve(path);
	}
};
