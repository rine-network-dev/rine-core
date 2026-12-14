// Which directory a received attachment may be saved into, beyond the config dirs.
// A user names a directory knowingly; an agent can be talked into one, so its choice is confined.
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { realOrSelf } from "../identity-record.js";
import { componentsBelow, foldComponent, hasDotComponent, isWithin } from "./attach-deny.js";
import {
	attachRoots,
	explicitAttachRoots,
	holdingRoot,
	isBroadRoot,
	judgedComponents,
} from "./attach-scope.js";
import { SaveRefusal } from "./save-refusal.js";

/** Who picked the directory a file is saved into. */
export const SaveDirChooser = { Agent: "agent", User: "user" } as const;
export type SaveDirChooser = (typeof SaveDirChooser)[keyof typeof SaveDirChooser];

export interface SaveDirPolicy {
	/** Who picked the directory. Defaults to the agent, the stricter. */
	readonly chosenBy?: SaveDirChooser;
	/** The agent's default save directory; anything inside it is always allowed. */
	readonly defaultDir?: string;
	/** The attach roots an agent may save into. Defaults to `attachRoots()`. */
	readonly roots?: readonly string[];
	/** The roots named in `RINE_ATTACH_ROOTS`. Defaults to that variable. */
	readonly explicitRoots?: readonly string[];
	/** The home folder the dot rule counts from. Defaults to the user's. */
	readonly home?: string;
}

/** A path as written (made absolute), or as the disk has it once every symlink is resolved. */
export type PathSpelling = (path: string) => string;
export const writtenSpelling: PathSpelling = (path) => resolve(path);
export const realSpelling: PathSpelling = (path) => realOrSelf(resolve(path));

// Directories whose every file is loaded or run by a tool or the system, whatever its name.
const AUTOLOAD_DIRS: readonly (readonly string[])[] = [
	[".claude", "commands"],
	[".claude", "agents"],
	[".claude", "skills"],
	[".cursor"],
	[".clinerules"],
	[".github"],
	[".bashrc.d"],
	[".config", "autostart"],
	["library", "launchagents"],
];

// Directories a service manager, shell or language runtime starts code from (a `.pth` file in
// `site-packages` runs on every interpreter start). A person naming one with `--dir` knows what
// it does; an agent a message talked into one must not write there, even inside a root it names.
const AGENT_AUTOLOAD_DIRS: readonly (readonly string[])[] = [
	[".config", "systemd"],
	[".local", "share", "systemd"],
	[".zshrc.d"],
	[".config", "fish", "conf.d"],
	["site-packages"],
	["dist-packages"],
	["node_modules"],
];

function inAutoloadDir(components: readonly string[], dirs: readonly (readonly string[])[]): boolean {
	const folded = components.map((part) => foldComponent(part).replace(/[. ]+$/, ""));
	return dirs.some((dir) =>
		folded.some((_, start) => dir.every((part, offset) => folded[start + offset] === part)),
	);
}

/**
 * Why `dir` (an absolute path, spelled as `spell` spells it) may not take a saved file, or
 * undefined. Never allowed: an autoload directory. Inside the default save directory: allowed.
 * A directory the user named may have no dot component below the home folder. One an agent chose
 * must lie inside an attach root: an explicit root is honoured, the working directory only when
 * it does not hold the whole home folder, and the dot rule runs on the part of the path that
 * root does not vouch for.
 */
export function saveDirRefusal(
	dir: string,
	policy: SaveDirPolicy,
	spell: PathSpelling,
): SaveRefusal | undefined {
	const components = dir.split(sep).filter((part) => part !== "");
	if (inAutoloadDir(components, AUTOLOAD_DIRS)) return SaveRefusal.DirAutoload;
	if (policy.chosenBy !== SaveDirChooser.User && inAutoloadDir(components, AGENT_AUTOLOAD_DIRS)) {
		return SaveRefusal.DirAutoload;
	}
	if (policy.defaultDir !== undefined && isWithin(dir, spell(policy.defaultDir))) return undefined;
	const home = spell(policy.home ?? homedir());
	if (policy.chosenBy === SaveDirChooser.User) {
		const below = isWithin(dir, home) ? componentsBelow(dir, home) : [];
		return hasDotComponent(below) ? SaveRefusal.DirDotComponent : undefined;
	}
	const explicit = (policy.explicitRoots ?? explicitAttachRoots()).map((root) => spell(root));
	const roots = (policy.roots ?? attachRoots()).map((root) => spell(root));
	const root = holdingRoot(dir, roots);
	if (root === undefined || (holdingRoot(dir, explicit) === undefined && isBroadRoot(root, home))) {
		return SaveRefusal.DirOutsideRoots;
	}
	return hasDotComponent(judgedComponents(dir, root, explicit, home))
		? SaveRefusal.DirDotComponent
		: undefined;
}
