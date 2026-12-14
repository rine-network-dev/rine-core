// The name a received attachment is saved under: `<message_short>-<index>-<safe name>`.
import { BadFileNameError, MAX_NAME_BYTES, clipToBytes, sanitizeName } from "./file-names.js";
import { SaveRefusal, SaveRefusedError } from "./save-refusal.js";

/** Which attachment of which message a file is: the hex head of the message id, and the manifest index. */
export interface SaveSlot {
	readonly messageShort: string;
	readonly index: number;
}

/** Which version of which space file a save is: the hex head of the space id, and the version number. */
export interface SpaceSaveSlot {
	readonly spaceShort: string;
	readonly version: number;
}

const HEX_SHORT = /^[0-9a-f]{8}$/;
/** A final extension: a dot and up to 15 characters that are not dots or spaces. */
const EXTENSION = /\.[^. ]{1,15}$/u;
/** Names a coding harness loads on its own, matched against the name as sent and as sanitized. */
const HARNESS_FILES: ReadonlySet<string> = new Set([
	"claude.md",
	"agents.md",
	"skill.md",
	".cursorrules",
	"gemini.md",
	".mcp.json",
]);

function hexHead(id: string): string {
	const short = id.replace(/-/g, "").toLowerCase().slice(0, 8);
	if (!HEX_SHORT.test(short)) throw new SaveRefusedError(SaveRefusal.BadSlot);
	return short;
}

/** The first 8 hex digits of a message id, the `<message_short>` of a saved name. */
export const messageShort = hexHead;

/** The first 8 hex digits of a space id, the `<space_short>` of a saved name. */
export const spaceShort = hexHead;

/** The `<message_short>-<index>-` or `<space_short>-v<n>-` a saved name starts with; refuses a bad slot. */
function slotPrefix(slot: SaveSlot | SpaceSaveSlot): string {
	const [short, number, label] =
		"spaceShort" in slot ? [slot.spaceShort, slot.version, "v"] : [slot.messageShort, slot.index, ""];
	if (!HEX_SHORT.test(short) || !Number.isSafeInteger(number) || number < 0) {
		throw new SaveRefusedError(SaveRefusal.BadSlot);
	}
	return `${short}-${label}${number}-`;
}

function splitExtension(name: string): [stem: string, extension: string] {
	const extension = EXTENSION.exec(name)?.[0] ?? "";
	return [name.slice(0, name.length - extension.length), extension];
}

function isHarnessFile(name: string): boolean {
	return HARNESS_FILES.has(name.normalize("NFKC").toLowerCase());
}

/** `name` for the `attempt`th try: attempt 1 is `name`, then `<stem>-2<ext>`, `<stem>-3<ext>`. */
export function withSuffix(name: string, attempt: number): string {
	if (attempt <= 1) return name;
	const [stem, extension] = splitExtension(name);
	return `${stem}-${attempt}${extension}`;
}

/**
 * The file name to save attachment `slot` of a message (or a version of a space file) as, from the
 * name its sender gave. The
 * sender's name is sanitized, loses trailing dots (Windows drops them), gets a `_` in front when
 * it is one a harness loads on its own (`claude.md`, `.cursorrules`, ...), and is cut, extension
 * kept, so the whole name stays within {@link MAX_NAME_BYTES}. Refuses with
 * {@link SaveRefusedError} (`bad_slot`, `bad_name`).
 */
export function safeSaveName(slot: SaveSlot | SpaceSaveSlot, name: string): string {
	const prefix = slotPrefix(slot);
	let safe: string;
	try {
		safe = sanitizeName(name).replace(/\.+$/, "");
	} catch (error) {
		throw error instanceof BadFileNameError ? new SaveRefusedError(SaveRefusal.BadName) : error;
	}
	const sentBase = name.split(/[/\\]/).pop() ?? "";
	const marked = isHarnessFile(sentBase) || isHarnessFile(safe) ? `_${safe}` : safe;
	const [stem, extension] = splitExtension(marked);
	const room = MAX_NAME_BYTES - Buffer.byteLength(prefix + extension);
	return prefix + clipToBytes(stem, room) + extension;
}
