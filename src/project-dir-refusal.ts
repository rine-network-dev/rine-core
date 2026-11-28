// What a refused project `.rine/` is called and said to be: a code a caller branches on,
// the one sentence each code is worded with, the record the walk keeps of a skipped dir and
// the error a dir the user bound (or one nobody can read) is refused with. The notice, the
// bind writer, `rine identity adopt` and that error all take their words from `refusalText`.
// The Python twin is `rine._project_dir_refusal`.
import * as fs from "node:fs";
import { BOUND_DIRS_FILE, linksToProjectEntry } from "./bound-dirs.js";
import { IDENTITY_FILE } from "./identity-record.js";
import { stripControl } from "./project-dir-identity.js";

/** The command that records a refused `.rine/` as this user's; it needs `--confirm <handle>`. */
export const ADOPT_COMMAND = "rine identity adopt";

/** Why a project `.rine/` is not adopted; the sentence for each is {@link refusalText}. */
export const ProjectDirRefusalCode = {
	ForeignOwner: "foreign_owner",
	Writable: "writable",
	NoIdentity: "no_identity",
	BadIdentity: "bad_identity",
	Unreadable: "unreadable",
	NotLinked: "not_linked",
	NotInStore: "not_in_store",
	RegistryUnreadable: "registry_unreadable",
	NotBound: "not_bound",
	PinMismatch: "pin_mismatch",
} as const;
export type ProjectDirRefusalCode = (typeof ProjectDirRefusalCode)[keyof typeof ProjectDirRefusalCode];

type PinMismatch = typeof ProjectDirRefusalCode.PinMismatch;

/** The two store entries of a link that no longer points where it was bound. */
export interface PinDetails {
	/** The store entry the registry pinned the link to. */
	boundTo: string;
	/** The store entry it points at now. */
	linksTo: string;
}

const SENTENCES: Record<Exclude<ProjectDirRefusalCode, PinMismatch>, string> = {
	foreign_owner: "it is owned by another user",
	writable: "it is writable by its group or by others",
	no_identity: "it holds no identity",
	bad_identity: `its ${IDENTITY_FILE} is unreadable`,
	unreadable: "it cannot be read by you",
	not_linked: "it is a folder, not a link into the identity store",
	not_in_store: "it links outside the identity store",
	registry_unreadable: `the list of bound project dirs cannot be read (~/.config/rine/${BOUND_DIRS_FILE})`,
	not_bound: "it is not one you made, bound or adopted here",
};

/** The sentence for `code`; a re-pointed link also names the entry it was bound to and the one it reaches now. */
export function refusalText(code: Exclude<ProjectDirRefusalCode, PinMismatch>): string;
export function refusalText(code: PinMismatch, pins: PinDetails): string;
export function refusalText(code: ProjectDirRefusalCode, pins?: PinDetails): string {
	if (code !== ProjectDirRefusalCode.PinMismatch) return SENTENCES[code];
	if (pins === undefined) throw new TypeError(`${code} needs the two store entries it names`);
	return `it now links to ${stripControl(pins.linksTo)}, not to ${stripControl(pins.boundTo)}, which you bound here`;
}

/** A project `.rine/` the walk skipped: its code, the sentence, and where it was copied from when known. */
export interface RefusedProjectDir {
	dir: string;
	code: ProjectDirRefusalCode;
	/** {@link refusalText} for the code. */
	reason: string;
	/** Where it was copied from: the location its `identity.json` records, when that is not where it is. */
	copied_from?: string;
	/** For an unbound link: another location where the store entry it points at is bound. */
	also_bound_at?: string;
	/** For a bound link now pointing elsewhere: the store entry the registry pinned it to. */
	bound_to?: string;
}

/** What to do by hand with a `.rine` that holds an identity itself, which `rine identity unbind` leaves alone. */
function byHand(held: "folder" | "link"): string {
	return `the ${held} by hand (\`rine identity unbind\` leaves it alone), then run \`rine identity bind <name>\``;
}

/**
 * How the `.rine` at `dir` holds an identity itself, which `rine identity unbind` leaves alone: a real
 * folder (or file), or a link to a project's own entry; undefined for any other link or one that cannot
 * be looked at (unbind then works).
 */
function heldBy(dir: string): "folder" | "link" | undefined {
	try {
		if (!fs.lstatSync(dir).isSymbolicLink()) return "folder";
		return linksToProjectEntry(dir) ? "link" : undefined;
	} catch {
		return undefined;
	}
}

function fixFor({ code, dir }: RefusedProjectDir): string {
	if (
		code === ProjectDirRefusalCode.ForeignOwner ||
		code === ProjectDirRefusalCode.Writable ||
		code === ProjectDirRefusalCode.Unreadable
	) {
		return "Make it yours and private (chmod 700), or run `rine identity unbind` here.";
	}
	if (code === ProjectDirRefusalCode.RegistryUnreadable) {
		return "Fix or remove that file, then run `rine identity bind <name>` again.";
	}
	const held = heldBy(dir);
	switch (code) {
		case ProjectDirRefusalCode.NoIdentity:
		case ProjectDirRefusalCode.BadIdentity: {
			const rebind = held === undefined ? "run `rine identity unbind` here and bind it again" : `remove ${byHand(held)}`;
			const restore = code === ProjectDirRefusalCode.NoIdentity ? `${IDENTITY_FILE} and profiles.json` : IDENTITY_FILE;
			return `Restore its ${restore}, or ${rebind}.`;
		}
		case ProjectDirRefusalCode.PinMismatch:
			if (held !== undefined) return `Remove ${byHand(held)}.`;
			return "If you re-pointed it, run `rine identity bind <name>` again; if not, remove the link.";
		default:
			return held === undefined ? "Run `rine identity unbind` here, then bind it again." : `Remove ${byHand(held)}.`;
	}
}

function subject({ code, dir }: RefusedProjectDir): string {
	switch (code) {
		case ProjectDirRefusalCode.Unreadable:
			return `The project config dir ${dir} cannot be read`;
		case ProjectDirRefusalCode.RegistryUnreadable:
			return `The project config dir ${dir} cannot be used`;
		default:
			return `The project config dir ${dir} is bound here but cannot be used`;
	}
}

/**
 * A project `.rine/` that cannot be used: one the registry binds, one nobody can read, or any one
 * while the registry cannot be read. The walk stops here: acting as the global identity instead
 * would swap who this process is.
 */
export class ProjectDirRefusedError extends Error {
	constructor(readonly refused: RefusedProjectDir) {
		super(`${subject(refused)}: ${refused.reason}. ${fixFor(refused)}`);
		this.name = "ProjectDirRefusedError";
	}
}
