// Taking delivery of a `rine.v1.space_update` notice. A notice names a version but nothing ties it to a
// row, so it is kept as a pending claim of the member whose key verified it and judged only against
// a listing (`settleNotices`), never stored as a mark. A notice is a hint, never a command: anything
// that is not exactly what a member's client seals is ignored without a word.
import type { MessageDecryptResult } from "../crypto/message.js";
import { isB64u32 } from "../files/manifest-fields.js";
import type { VersionStatus, VersionMark } from "./space-chain.js";
import { SPACE_UPDATE_TYPE } from "./space-notice.js";
import type { NoticeMark, SpaceStateStore } from "./space-state.js";

interface ParsedNotice {
	spaceId: string;
	pathTag: string;
	n: number;
	versionHash: string;
}

/** The fields a notice needs, or undefined when `plaintext` is not a notice with them. */
function parseNotice(plaintext: string): ParsedNotice | undefined {
	let notice: unknown;
	try {
		notice = JSON.parse(plaintext);
	} catch {
		return undefined;
	}
	if (typeof notice !== "object" || notice === null) return undefined;
	const { space_id: spaceId, path_tag: pathTag, n, version_hash: versionHash } = notice as Record<string, unknown>;
	if (typeof spaceId !== "string" || !isB64u32(pathTag) || !isB64u32(versionHash)) return undefined;
	if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return undefined;
	return { spaceId, pathTag, n, versionHash };
}

/**
 * Keeps the pending notice a decrypted space notice names. It counts only when the message is a
 * space update, its decrypt verified and carries text, it names the space of the group it was posted
 * in (a space has its group's id), and its version is above the entry's high-water mark (the
 * verified chain already pins anything at or below it). The author is the kid whose key verified the
 * message. Returns whether a notice was taken.
 */
export function ingestSpaceNotice(
	state: SpaceStateStore,
	groupId: string,
	messageType: string,
	result: MessageDecryptResult,
): boolean {
	if (messageType !== SPACE_UPDATE_TYPE) return false;
	if (!result.verified || result.plaintext === undefined) return false;
	const notice = parseNotice(result.plaintext);
	const spaceId = groupId.toLowerCase();
	if (notice === undefined || notice.spaceId.toLowerCase() !== spaceId) return false;
	const mark = state.highWater(spaceId, notice.pathTag);
	if (mark !== undefined && notice.n <= mark.n) return false;
	state.recordNotice(spaceId, notice.pathTag, {
		n: notice.n,
		version_hash: notice.versionHash,
		author_kid: result.senderKid,
	});
	return true;
}

/** A listing's rows as `settleNotices` reads them. */
interface ListedRow {
	n: number;
	author_kid: string;
}

/**
 * Sorts an entry's pending notices against a full listing. A notice above the listing's head stays
 * pending, unchecked. One at or below it is `checked` (the listing must hold its row with its hash)
 * and settled, except that a notice whose row is missing stays pending so it alarms until the server
 * serves the row. A verified row signed by another member is settled unchecked: a member cannot speak
 * for another member's signed version.
 */
export function settleNotices(
	rows: readonly ListedRow[],
	status: ReadonlyMap<number, VersionStatus>,
	notices: readonly NoticeMark[],
): { checked: VersionMark[]; settled: NoticeMark[] } {
	const head = rows.reduce((top, row) => Math.max(top, row.n), 0);
	const checked: VersionMark[] = [];
	const settled: NoticeMark[] = [];
	for (const notice of notices) {
		if (notice.n > head) continue;
		const row = rows.find((listed) => listed.n === notice.n);
		if (row !== undefined) {
			settled.push(notice);
			if (status.get(row.n) === "verified" && row.author_kid !== notice.author_kid) continue;
		}
		checked.push({ n: notice.n, version_hash: notice.version_hash });
	}
	return { checked, settled };
}
