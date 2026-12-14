// Why a local file may not be attached or saved. The Python twin is `rine.local_files`.

/** The stable code of {@link AttachPathRefusedError}. */
export const ATTACH_PATH_REFUSED_CODE = "attach_path_refused";

/** Why {@link resolveAttachPath} or {@link readAttachFile} refused a path. */
export const AttachPathRefusal = {
	EmptyPath: "empty_path",
	NulByte: "nul_byte",
	/** Nothing is there, or a part of the path is not a folder, loops or is too long. */
	NotFound: "not_found",
	/** The path exists but cannot be looked at (permissions, I/O). */
	Unreadable: "unreadable",
	/** The real file is outside the working directory and every configured root. */
	OutsideRoots: "outside_roots",
	/** The path is spelled inside a root, but a symlink leads out of it. */
	SymlinkEscape: "symlink_escape",
	/** The file is inside a rine config dir, identity store or owner dir. */
	ConfigDir: "config_dir",
	/** A component starts with a dot. */
	DotComponent: "dot_component",
	/** A component looks like a key, certificate, credential or secret. */
	DeniedName: "denied_name",
	/** A component holds a control, format, surrogate or unassigned code point. */
	ForbiddenCharacter: "forbidden_character",
	NotRegularFile: "not_regular_file",
	/** The file has more than one hard link, so another name could be a denied one. */
	HardLinked: "hard_linked",
	/** The working directory is `/` or holds the whole home folder, and no explicit root names the file. */
	CwdTooBroad: "cwd_too_broad",
	/** The config dir could not be worked out, so the denylist cannot be built: refuse. */
	ConfigDirUnresolved: "config_dir_unresolved",
	/** The file is not the one the check approved any more (swapped, grown, removed). */
	ChangedAfterCheck: "changed_after_check",
} as const;
export type AttachPathRefusal = (typeof AttachPathRefusal)[keyof typeof AttachPathRefusal];

const MESSAGES: Record<AttachPathRefusal, string> = {
	[AttachPathRefusal.EmptyPath]: "The attachment path is empty.",
	[AttachPathRefusal.NulByte]: "The attachment path contains a NUL byte.",
	[AttachPathRefusal.NotFound]: "No file is at that path.",
	[AttachPathRefusal.Unreadable]: "That path cannot be read.",
	[AttachPathRefusal.OutsideRoots]:
		"That file is outside the working directory and RINE_ATTACH_ROOTS. Copy it into the working directory to attach it.",
	[AttachPathRefusal.SymlinkEscape]:
		"A symlink on that path leads outside the working directory and RINE_ATTACH_ROOTS.",
	[AttachPathRefusal.ConfigDir]: "That file is inside a rine config directory and is never attached.",
	[AttachPathRefusal.DotComponent]:
		"A part of that path starts with a dot; such files and folders are never attached.",
	[AttachPathRefusal.DeniedName]:
		"That file looks like a key, certificate or credential and is never attached.",
	[AttachPathRefusal.ForbiddenCharacter]:
		"A part of that path holds a control, invisible or unassigned character; such files are never attached.",
	[AttachPathRefusal.NotRegularFile]: "Only regular files can be attached.",
	[AttachPathRefusal.HardLinked]:
		"That file has more than one hard link, so it may be a denied file under another name and is never attached.",
	[AttachPathRefusal.CwdTooBroad]:
		"The working directory is the filesystem root or holds your whole home folder, so it is not used as a place to attach from. Name the folders to attach from in RINE_ATTACH_ROOTS.",
	[AttachPathRefusal.ConfigDirUnresolved]:
		"The rine config directory could not be resolved, so the attachment was refused.",
	[AttachPathRefusal.ChangedAfterCheck]:
		"The file changed after it was checked and was not read.",
};

/** A path the attach rules refuse. Nothing was read. */
export class AttachPathRefusedError extends Error {
	readonly code = ATTACH_PATH_REFUSED_CODE;

	constructor(readonly reason: AttachPathRefusal) {
		super(MESSAGES[reason]);
		this.name = "AttachPathRefusedError";
	}
}
