/**
 * What a thread read did to a closed group's local MLS state.
 *
 * `message-mls.ts::readMlsGroupMessage` attaches a catch-up result to the row it
 * opens, and `rine read` reports it. A thread read opens its group rows through
 * the same decrypt, so the same result arrives here; this module is how it
 * reaches the surface instead of being dropped with the row it rode in on.
 *
 * It rides on the row that ran the sync, which is as often as not a control
 * frame the transcript then hides — so a surface asks for the summary BEFORE it
 * filters rows ({@link splitThreadCatchUp}), never from what it kept.
 */

import type { MlsSyncResult } from "../mls-ops-sync.js";
import { catchUpNote } from "../mls-seat-sentences.js";

/**
 * The catch-up as every surface reports it: the commits applied, the epoch that
 * left this agent on, and whether one of them evicted it. The same three fields
 * as the `catch_up` of `rine read --json`, without the internal escrow report.
 */
export type ThreadCatchUp = Pick<MlsSyncResult, "processed" | "epoch" | "evicted">;

/** The row-level carrier: present only on the row whose read ran a sync. */
export interface CatchUpCarrier {
	catch_up?: ThreadCatchUp;
}

/** The public shape of a sync result, or nothing when no sync ran. */
export function reportedCatchUp(result: { catchUp?: MlsSyncResult }): CatchUpCarrier {
	const { catchUp } = result;
	if (!catchUp) return {};
	const { processed, epoch, evicted } = catchUp;
	return { catch_up: { processed, epoch, evicted } };
}

/**
 * Mark an error a read threw AFTER its recovery sync had run with what that sync
 * applied, so the sync is not lost with the read that failed: a recovery is the
 * read most likely to have applied a backlog, or to have evicted this agent.
 * {@link recoveredCatchUp} reads it back. The error itself is unchanged.
 */
export function withRecoverySync<E>(err: E, catchUp: MlsSyncResult): E {
	if (typeof err === "object" && err !== null) Object.assign(err, { catchUp });
	return err;
}

/** What {@link withRecoverySync} marked on a thrown value, projected like {@link reportedCatchUp}. */
export function recoveredCatchUp(err: unknown): CatchUpCarrier {
	if (typeof err !== "object" || err === null) return {};
	return reportedCatchUp(err as { catchUp?: MlsSyncResult });
}

/**
 * The `catch_up` / `catch_up_note` pair every JSON surface carries, from a
 * catch-up already folded ({@link foldCatchUps}) or reported
 * ({@link reportedCatchUp}). The note is the one sentence `rine read` prints and
 * is absent when the catch-up changed nothing; `{}` when no catch-up is given.
 */
export function catchUpFields(
	catchUp: ThreadCatchUp | null | undefined,
): { catch_up?: ThreadCatchUp; catch_up_note?: string } {
	if (!catchUp) return {};
	const note = catchUpNote(catchUp);
	return { catch_up: catchUp, ...(note ? { catch_up_note: note } : {}) };
}

/**
 * Fold the catch-ups a read reported into ONE answer.
 *
 * `null` unless the read actually changed this agent's state — a sync that
 * applied nothing (`processed: 0`, not evicted) is a current view and says
 * nothing. Otherwise the commits applied sum, the epoch is the latest one
 * reported, and `evicted` holds if any of them evicted.
 */
export function foldCatchUps(
	reported: Iterable<ThreadCatchUp | undefined>,
): ThreadCatchUp | null {
	let processed = 0;
	let epoch = 0;
	let evicted = false;
	for (const catchUp of reported) {
		if (!catchUp) continue;
		processed += catchUp.processed;
		epoch = Math.max(epoch, catchUp.epoch);
		evicted ||= catchUp.evicted;
	}
	return processed > 0 || evicted ? { processed, epoch, evicted } : null;
}

/**
 * Take the catch-up off a render's rows and fold it into ONE answer
 * ({@link foldCatchUps}).
 *
 * The rows come back without the per-row field: the summary is the one place a
 * thread read reports it.
 */
export function splitThreadCatchUp<T extends CatchUpCarrier>(
	entries: readonly T[],
): { entries: Omit<T, "catch_up">[]; catchUp: ThreadCatchUp | null } {
	const bare: Omit<T, "catch_up">[] = [];
	for (const row of entries) {
		const { catch_up: _reported, ...rest } = row;
		bare.push(rest);
	}
	return { entries: bare, catchUp: foldCatchUps(entries.map((r) => r.catch_up)) };
}
