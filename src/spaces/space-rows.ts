// What a surface shows of a space entry or version: plain JSON-safe rows with the signed facts.
// Names, paths and notes come from other members, so a surface presents these rows as data.
import type { VersionStatus } from "./space-chain.js";
import type { ListingAlarm } from "./space-errors.js";
import type { SpaceEntryInfo, SpaceUnreadable, SpaceVersionInfo } from "./space-view.js";
import type { VersionState } from "./space-version.js";

export interface SpaceVersionView {
	n: number;
	state: VersionState;
	verification: VersionStatus;
	author_agent_id: string | null;
	created_at: string;
	expires_at: string | null;
	/** Absent for a version whose meta is not shown (unverified, or no key for its epoch). */
	path?: string;
	name?: string;
	media_type?: string;
	size?: number;
	note?: string;
	deleted?: true;
	unreadable?: SpaceUnreadable;
}

export interface SpaceEntryView extends SpaceVersionView {
	path_tag: string;
	alarm: ListingAlarm | null;
}

/** One version as a row: the signed meta where it opens, the verification verdict always. */
export function versionRow(info: SpaceVersionInfo): SpaceVersionView {
	const { meta } = info;
	return {
		n: info.n,
		state: info.state,
		verification: info.status,
		author_agent_id: info.authorAgentId,
		created_at: info.createdAt,
		expires_at: info.expiresAt,
		...(meta === undefined ? {} : { path: meta.path }),
		...(meta !== undefined && "deleted" in meta ? { deleted: true as const } : {}),
		...(meta !== undefined && "name" in meta ? { name: meta.name, media_type: meta.media_type, size: meta.size } : {}),
		...(meta?.note === undefined ? {} : { note: meta.note }),
		...(info.unreadable === undefined ? {} : { unreadable: info.unreadable }),
	};
}

/** One entry of a listing as a row: its current version, its path tag and the alarm its own row raised. */
export function entryRow(entry: SpaceEntryInfo): SpaceEntryView {
	return { ...versionRow(entry.current), path_tag: entry.pathTag, alarm: entry.alarm };
}
