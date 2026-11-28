// Where the config dirs live and what resolving one yields. A leaf: it imports no module
// that reads a file, so the walk, the identity store and the owner dir all import it
// without a cycle.
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { realOrSelf } from "./identity-record.js";
import type { RefusedProjectDir } from "./project-dir-refusal.js";

/** The file a config dir keeps its profiles in; the walk looks for it. */
export const PROFILES_FILE = "profiles.json";
/** The profile a call uses when it names none. */
export const DEFAULT_PROFILE = "default";
/** The per-project config dir's name. */
export const PROJECT_CONFIG_DIR = ".rine";

export const CONFIG_DIR_ENV = "RINE_CONFIG_DIR";
/** The project root a harness (Claude Code) names; the walk starts there instead of the cwd. */
export const PROJECT_DIR_ENV = "CLAUDE_PROJECT_DIR";

/** Where the walk starts: an absolute `CLAUDE_PROJECT_DIR`, else the cwd. */
export function projectWalkStart(): string {
	const named = process.env[PROJECT_DIR_ENV];
	return named !== undefined && isAbsolute(named) ? named : process.cwd();
}

/** Whether `path` is the home directory, in its written or its resolved spelling; the walk never visits it. */
export function isHomeDir(path: string): boolean {
	const home = homedir();
	return path === resolve(home) || path === realOrSelf(home);
}

/** The project `.rine` a command makes: the one the walk reads, `<walk start>/.rine`. */
export function projectLinkPath(): string {
	return join(projectWalkStart(), PROJECT_CONFIG_DIR);
}

/** Why a project `.rine` cannot be made here (the walk never reads one in the home directory), or undefined. */
export function projectLinkRefusal(): string | undefined {
	return isHomeDir(resolve(projectWalkStart()))
		? "Refusing to put a project .rine in your home directory: the walk never reads one there."
		: undefined;
}

/** `~/.config/rine`: the dir resolution falls back to, and where the bound-dirs registry lives. */
export function globalConfigDir(): string {
	return join(homedir(), ".config", "rine");
}

/** Where `rine identity new <name>` keeps a named identity, and what `rine identity bind` links to. */
export function identityStoreDir(): string {
	return join(homedir(), ".config", "rine-ids");
}

/** The owner dir when neither `RINE_OWNER_DIR` nor an `identity.json` hint names one. */
export function ownerDirDefault(): string {
	return join(homedir(), ".config", "rine-owner");
}

/** Where `rine identity new --org new` keeps the org root of a project's own org. */
export function ownerStoreDir(slug: string): string {
	return join(homedir(), ".config", "rine-owners", slug);
}

/** Which rung of the resolution order answered. */
export const ConfigDirSource = {
	/** A caller named the dir: {@link configDirAt}, with no resolution behind it. */
	Explicit: "explicit",
	Env: "env",
	Project: "project",
	Global: "global",
} as const;
export type ConfigDirSource =
	(typeof ConfigDirSource)[keyof typeof ConfigDirSource];

/**
 * A resolved config dir. Read and write its files through {@link path} (or
 * {@link file}); print it through {@link shown} or {@link show}. The two differ for
 * a project `.rine` link: `shown` is the link as found, `path` the store entry it
 * pointed at when the walk accepted it, so a link swapped later is not followed.
 */
export class ConfigDir {
	constructor(
		/** The verified store entry: the only path a file is read or written at. */
		readonly path: string,
		/** The dir as found, never symlink-resolved: a bound `.rine` stays `.rine`. For display only. */
		readonly shown: string,
		readonly source: ConfigDirSource,
		/** Project `.rine` dirs the walk skipped and why; absent when it skipped none. */
		readonly refused?: RefusedProjectDir[],
	) {}

	/** `parts` joined onto {@link path}. */
	file(...parts: string[]): string {
		return join(this.path, ...parts);
	}

	/** `p`, a path under {@link path}, as the same path under {@link shown}; any other path unchanged. */
	show(p: string): string {
		if (p === this.path) return this.shown;
		return p.startsWith(this.path + sep) ? join(this.shown, p.slice(this.path.length + 1)) : p;
	}
}

/** The dir a caller names, with no walk: its path is also what it shows. */
export function configDirAt(path: string): ConfigDir {
	return new ConfigDir(path, path, ConfigDirSource.Explicit);
}
