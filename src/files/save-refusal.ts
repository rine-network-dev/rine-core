// Why a received attachment was not saved to disk. The Python twin is `rine.local_files`.

/** The stable code of {@link SaveRefusedError}. */
export const ATTACH_SAVE_REFUSED_CODE = "attach_save_refused";

/** Why a save was refused. */
export const SaveRefusal = {
	/** The message short or index that names the attachment is malformed. */
	BadSlot: "bad_slot",
	/** The sender's name is empty once made safe. */
	BadName: "bad_name",
	/** The directory is inside a rine config dir, identity store or owner dir. */
	DirDenied: "dir_denied",
	DirNotDirectory: "dir_not_directory",
	/** An agent chose a directory outside the default save folder and the attach roots. */
	DirOutsideRoots: "dir_outside_roots",
	/** The directory has a dot component below the home folder. */
	DirDotComponent: "dir_dot_component",
	/** A tool or the system loads every file of the directory (`.claude/commands`, LaunchAgents). */
	DirAutoload: "dir_autoload",
	/** Saving would take the agent's attachments folder past the local cap. */
	LocalCapExceeded: "local_cap_exceeded",
	/** Every numbered variant of the name is taken. */
	NoFreeName: "no_free_name",
	/** The config dir could not be worked out, so the denied dirs are unknown: refuse. */
	ConfigDirUnresolved: "config_dir_unresolved",
} as const;
export type SaveRefusal = (typeof SaveRefusal)[keyof typeof SaveRefusal];

const MESSAGES: Record<SaveRefusal, string> = {
	[SaveRefusal.BadSlot]: "The attachment is not identified by a valid message id and index.",
	[SaveRefusal.BadName]: "The attachment's name has no letter or digit to save it under.",
	[SaveRefusal.DirDenied]: "Attachments are never saved into a rine config directory.",
	[SaveRefusal.DirNotDirectory]: "The save location is not a directory.",
	[SaveRefusal.DirOutsideRoots]:
		"An agent may save only into the default attachments folder or a folder named in RINE_ATTACH_ROOTS. A working directory that is / or holds your whole home folder does not count.",
	[SaveRefusal.DirDotComponent]:
		"A part of that save location starts with a dot; attachments are never saved into such folders.",
	[SaveRefusal.DirAutoload]:
		"That folder is read automatically by a tool or the system (commands, agents, launch agents, autostart), so attachments are never saved there.",
	[SaveRefusal.LocalCapExceeded]:
		"Saved attachments would pass the 1 GB local limit. Delete some saved attachments first.",
	[SaveRefusal.NoFreeName]: "Too many saved files share this name.",
	[SaveRefusal.ConfigDirUnresolved]:
		"The rine config directory could not be resolved, so nothing was saved.",
};

/** A save the rules refuse. Nothing was written. */
export class SaveRefusedError extends Error {
	readonly code = ATTACH_SAVE_REFUSED_CODE;

	constructor(readonly reason: SaveRefusal) {
		super(MESSAGES[reason]);
		this.name = "SaveRefusedError";
	}
}
