// What a space client remembers between calls: the highest version it has seen of each entry (so a
// rollback is noticed), the notices it has received and not yet checked against a listing, and the
// key ring it opened (so it does not open envelopes on every call).
import type { VersionMark } from "./space-chain.js";

/** A JSON object the ring owner (`space-ring.ts`) shapes; a store keeps it without reading it. */
export type RingRecord = Record<string, unknown>;

/** A version a received notice names, with the kid whose key verified the notice. */
export interface NoticeMark extends VersionMark {
	author_kid: string;
}

/** The notices kept per entry; more are a flood, and the highest versions are the likeliest forged. */
export const NOTICES_MAX = 16;

/**
 * The state store of a space client. Synchronous on purpose: the config-dir store is a short
 * locked read and write of one small file. Pocket and other hosts supply their own.
 */
export interface SpaceStateStore {
	/** The mark recorded for the entry `pathTag` of a space, or undefined when none is. */
	highWater(spaceId: string, pathTag: string): VersionMark | undefined;
	/**
	 * Records `mark` for an entry. It never lowers a mark already recorded: a lower `n`, or another
	 * hash at the same `n`, is a rollback for the caller to raise, and the stored mark stays.
	 */
	recordHighWater(spaceId: string, pathTag: string, mark: VersionMark): void;
	/** The notices received for an entry and not yet settled by a read of its log. */
	notices(spaceId: string, pathTag: string): readonly NoticeMark[];
	/** Keeps `notice` for an entry (see {@link withNotice}); it never touches the high-water mark. */
	recordNotice(spaceId: string, pathTag: string, notice: NoticeMark): void;
	/** Removes the notices that match `settled` exactly, so one received meanwhile stays. */
	dropNotices(spaceId: string, pathTag: string, settled: readonly NoticeMark[]): void;
	/** The cached key ring of a space, or undefined when none is stored. */
	ring(spaceId: string): RingRecord | undefined;
	/** Replaces the cached key ring of a space. */
	storeRing(spaceId: string, ring: RingRecord): void;
}

/** The mark that stays when `mark` is offered over `current`: the higher `n`, the earlier one on a tie. */
export function higherMark(
	current: VersionMark | undefined,
	mark: VersionMark,
): VersionMark {
	return current !== undefined && current.n >= mark.n ? current : mark;
}

/**
 * The notices an entry holds once `notice` arrives: one per `(n, author_kid)`, the first kept, and at
 * most {@link NOTICES_MAX}, the highest versions dropped on overflow. Oldest version first.
 */
export function withNotice(
	held: readonly NoticeMark[],
	notice: NoticeMark,
): NoticeMark[] {
	if (held.some((other) => other.n === notice.n && other.author_kid === notice.author_kid)) {
		return [...held];
	}
	return [...held, notice].sort((a, b) => a.n - b.n).slice(0, NOTICES_MAX);
}

/** `held` without the notices that equal one of `settled` in all three fields. */
export function withoutNotices(
	held: readonly NoticeMark[],
	settled: readonly NoticeMark[],
): NoticeMark[] {
	return held.filter(
		(notice) =>
			!settled.some(
				(done) =>
					done.n === notice.n &&
					done.version_hash === notice.version_hash &&
					done.author_kid === notice.author_kid,
			),
	);
}

/** The default store: marks, notices and rings live as long as the object does. */
export class MemorySpaceState implements SpaceStateStore {
	private readonly marks = new Map<string, VersionMark>();
	private readonly pending = new Map<string, readonly NoticeMark[]>();
	private readonly rings = new Map<string, RingRecord>();

	highWater(spaceId: string, pathTag: string): VersionMark | undefined {
		return this.marks.get(markKey(spaceId, pathTag));
	}

	recordHighWater(spaceId: string, pathTag: string, mark: VersionMark): void {
		const key = markKey(spaceId, pathTag);
		this.marks.set(key, higherMark(this.marks.get(key), mark));
	}

	notices(spaceId: string, pathTag: string): readonly NoticeMark[] {
		return this.pending.get(markKey(spaceId, pathTag)) ?? [];
	}

	recordNotice(spaceId: string, pathTag: string, notice: NoticeMark): void {
		this.pending.set(markKey(spaceId, pathTag), withNotice(this.notices(spaceId, pathTag), notice));
	}

	dropNotices(spaceId: string, pathTag: string, settled: readonly NoticeMark[]): void {
		const key = markKey(spaceId, pathTag);
		const kept = withoutNotices(this.notices(spaceId, pathTag), settled);
		if (kept.length === 0) this.pending.delete(key);
		else this.pending.set(key, kept);
	}

	ring(spaceId: string): RingRecord | undefined {
		return this.rings.get(spaceId);
	}

	storeRing(spaceId: string, ring: RingRecord): void {
		this.rings.set(spaceId, { ...ring });
	}
}

/** Space ids and path tags are b64u or uuid text, which never holds a NUL. */
const markKey = (spaceId: string, pathTag: string): string =>
	`${spaceId}\u0000${pathTag}`;
