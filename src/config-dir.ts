// Which runtime config dir this process acts from, and why that one.
import * as fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	CONFIG_DIR_ENV,
	ConfigDir,
	ConfigDirSource,
	PROFILES_FILE,
	PROJECT_CONFIG_DIR,
	globalConfigDir,
	isHomeDir,
	projectWalkStart,
} from "./config-location.js";
import { UPGRADE_DETAIL } from "./crypto/upgrade-detail.js";
import { isPermissionError } from "./errno.js";
import { leadsNowhere } from "./owned-file.js";
import { checkProjectDir, isBoundEntry, noticeRefusedProjectDir } from "./project-dir-check.js";
import type { RefusedProjectDir } from "./project-dir-refusal.js";

/** The retired sign-in file. Discovery refuses a dir that holds only this one. */
const LEGACY_SIGN_IN_FILE = "credentials.json";

function refuseRetiredSignIn(dir: string): void {
	if (
		!fs.existsSync(join(dir, PROFILES_FILE)) &&
		fs.existsSync(join(dir, LEGACY_SIGN_IN_FILE))
	) {
		throw new Error(UPGRADE_DETAIL);
	}
}

/**
 * {@link checkProjectDir}, or undefined when an unbound `candidate` went away or
 * stopped leading anywhere while it was checked (a bind, unbind or checkout in
 * another shell swapped in a looping link or a file): there is no candidate here.
 * A bound one that does so is refused by `checkProjectDir` itself.
 */
function checkIfStillThere(candidate: string): RefusedProjectDir | string | undefined {
	try {
		return checkProjectDir(candidate);
	} catch (error) {
		if (leadsNowhere(error)) return undefined;
		throw error;
	}
}

/**
 * The store entry {@link checkProjectDir} verified `candidate` as, or undefined when it
 * refuses it or it is gone. Read the project's files under the entry, never through the
 * link, which may be swapped after the check. A bound or unreadable candidate throws
 * {@link ProjectDirRefusedError}.
 */
export function verifiedProjectDir(candidate: string): string | undefined {
	const checked = checkIfStillThere(candidate);
	return typeof checked === "string" ? checked : undefined;
}

/**
 * Whether `candidate` is one to check: it holds `profiles.json`, it is a `.rine` this
 * user's registry binds (one whose store entry went missing is still the user's, and the
 * check refuses it), or it is one this user may not look into (the check then says it
 * cannot be read).
 */
function isCandidate(candidate: string): boolean {
	try {
		fs.statSync(join(candidate, PROFILES_FILE));
		return true;
	} catch (error) {
		return isPermissionError(error) || isBoundEntry(candidate);
	}
}

/**
 * The nearest adoptable `<d>/.rine` ({@link isCandidate}), walking up from
 * `start`; a candidate {@link checkProjectDir} refuses is recorded in `refused`,
 * noticed once and walked past. `$HOME` itself is never visited (in either its
 * written or its resolved spelling), so `$HOME/.rine` is never a project dir; a
 * start outside `$HOME` walks to the root.
 */
function findProjectDir(
	start: string,
	refused: RefusedProjectDir[],
): { shown: string; path: string } | undefined {
	for (let at = resolve(start); !isHomeDir(at); at = dirname(at)) {
		const candidate = join(at, PROJECT_CONFIG_DIR);
		refuseRetiredSignIn(candidate);
		if (isCandidate(candidate)) {
			const checked = checkIfStillThere(candidate);
			if (typeof checked === "string") return { shown: candidate, path: checked };
			if (checked !== undefined) {
				refused.push(checked);
				noticeRefusedProjectDir(checked);
			}
		}
		if (dirname(at) === at) return undefined;
	}
	return undefined;
}

/**
 * The runtime config dir: its verified path, how it is shown and the rung that chose it, first match of:
 * 1. `RINE_CONFIG_DIR`;
 * 2. the nearest `.rine` holding `profiles.json`, walking up from
 *    `CLAUDE_PROJECT_DIR` (when absolute) or the cwd, stopping before `$HOME`;
 * 3. `~/.config/rine`, which is also where a fresh onboarding writes.
 * A project `.rine` that {@link checkProjectDir} refuses (owned by another
 * user, writable by others, without a sound `identity.json`, a real folder, a
 * link outside the identity store, or not listed in this user's `bound-dirs.json`) is skipped
 * with a notice naming who it would make this agent and `rine identity adopt`
 * (the walk continues, so the global dir answers when nothing else does). One the
 * registry binds that fails the check (a gone store entry included), or that this
 * user cannot read, is never walked past: it throws {@link ProjectDirRefusedError}. So does
 * any `.rine` entry on the walk when `bound-dirs.json` cannot be read or parsed (code
 * `registry_unreadable`): without the registry nothing can be told as bound. `RINE_CONFIG_DIR`
 * and a tree with no `.rine` never read it. A
 * candidate holding only the retired sign-in file stops discovery with the upgrade text;
 * it is never silently skipped. The Python twin is `rine._config_dir.resolve_config_dir`.
 */
export function resolveConfigDir(): ConfigDir {
	const fromEnv = process.env[CONFIG_DIR_ENV];
	if (fromEnv) {
		refuseRetiredSignIn(fromEnv);
		const absolute = resolve(fromEnv);
		return new ConfigDir(absolute, absolute, ConfigDirSource.Env);
	}
	const refused: RefusedProjectDir[] = [];
	const project = findProjectDir(projectWalkStart(), refused);
	const skipped = refused.length > 0 ? refused : undefined;
	if (project !== undefined) {
		return new ConfigDir(project.path, project.shown, ConfigDirSource.Project, skipped);
	}
	const global = globalConfigDir();
	refuseRetiredSignIn(global);
	return new ConfigDir(global, global, ConfigDirSource.Global, skipped);
}
