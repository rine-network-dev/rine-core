// Reading the file a path check approved, without trusting the path a second time.
import * as fs from "node:fs";
import { AttachPathRefusal, AttachPathRefusedError } from "./attach-refusal.js";
import type { ResolvedAttachPath } from "./attach-path.js";

const READ_FLAGS =
	fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

function changed(): never {
	throw new AttachPathRefusedError(AttachPathRefusal.ChangedAfterCheck);
}

function realPathOrChanged(path: string): string {
	try {
		return fs.realpathSync.native(path);
	} catch {
		return changed();
	}
}

/**
 * The bytes of the file `resolved` approved. A path can be swapped between the check and the
 * read, so this opens the real path without following a link in its last part (and without
 * blocking on a fifo put there), then requires that the open file is the one the check saw
 * (same device and inode, a regular file, same size, no longer reachable through a different
 * real path) before reading from that descriptor. Anything else is `changed_after_check`.
 */
export async function readAttachFile(resolved: ResolvedAttachPath): Promise<Uint8Array> {
	const handle = await fs.promises.open(resolved.path, READ_FLAGS).catch(changed);
	try {
		const stat = await handle.stat({ bigint: true });
		if (
			!stat.isFile() ||
			stat.dev !== resolved.dev ||
			stat.ino !== resolved.ino ||
			Number(stat.size) !== resolved.size
		) {
			changed();
		}
		if (realPathOrChanged(resolved.path) !== resolved.path) changed();
		const bytes = await handle.readFile();
		if (bytes.length !== resolved.size) changed();
		return bytes;
	} finally {
		await handle.close();
	}
}
