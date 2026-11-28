// What a lock file says (file-lock.ts holds the protocol): its body, and the verdict on a
// lock found after a failed create. The body is read by the Python twin
// (`rine._file_lock`), so a field added here is added there.

import * as fs from "node:fs";
import { hostname } from "node:os";
import { isErrno } from "./errno.js";

export interface LockFile {
	pid: number;
	host?: string;
	acquired_at: number;
	token?: string;
}

export function lockBody(nowMs: number, token: string): string {
	const body: LockFile = {
		pid: process.pid,
		host: hostname(),
		acquired_at: nowMs,
		token,
	};
	return `${JSON.stringify(body)}\n`;
}

// Lock states observed after a failed (EEXIST) create — mirrors the Python names.
// MISSING is deliberately NOT stealable: a lock that already vanished is a normal
// release, not a crashed holder, and stealing on ENOENT is a TOCTOU trap (a new
// holder could have re-created it fresh between our read and the steal → two holders).
export type LockState = "missing" | "fresh" | "stale";

/** True when `held` was written on this host by a process that no longer exists. */
function holderIsGone(held: LockFile): boolean {
	if (held.host !== hostname() || !Number.isInteger(held.pid) || held.pid <= 0)
		return false;
	try {
		process.kill(held.pid, 0);
		return false;
	} catch (err) {
		return isErrno(err, "ESRCH"); // EPERM: it exists, owned by someone else
	}
}

export function lockState(path: string, nowMs: number, staleMs: number): LockState {
	let acquiredAt: number;
	try {
		const raw = fs.readFileSync(path, "utf-8");
		// An empty lock is a holder between its in-place create and its write (a
		// filesystem without hard links), so its age is the file's own.
		if (raw === "") {
			acquiredAt = fs.statSync(path).mtimeMs;
		} else {
			const held = JSON.parse(raw) as LockFile;
			if (holderIsGone(held)) return "stale";
			acquiredAt = Number(held.acquired_at);
		}
	} catch (err) {
		return isErrno(err, "ENOENT")
			? "missing"
			: "stale"; // unreadable or garbage — a crashed writer's leftovers
	}
	if (!Number.isFinite(acquiredAt)) return "stale";
	// A stamp from the future (a wall clock stepped back) reads as fresh: it may be a
	// live holder's, and stealing it would give the lock two holders.
	return nowMs - acquiredAt < staleMs ? "fresh" : "stale";
}
