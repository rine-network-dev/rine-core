// The wire shapes of the entry routes. Byte fields are unpadded base64url strings. No response says
// whether a hold deferred a destroy: a reader cannot tell one.
import type { SpaceVersionRow } from "./space-version.js";

/** A version as the server returns it: what a verifier needs, plus ids, sizes and times. */
export interface VersionRead extends SpaceVersionRow {
	blob_id: string | null;
	cipher_size: number | null;
	author_agent_id: string | null;
	author_org_id: string | null;
	created_at: string;
	superseded_at: string | null;
	expires_at: string | null;
}

export interface EntryRead {
	entry_id: string;
	path_tag: string;
	current: VersionRead;
	deleted: boolean;
	removed_by_org_id: string | null;
}

export interface EntryPage {
	items: EntryRead[];
	next_cursor: string | null;
}

/** The log of one entry, oldest first. */
export interface EntryLog {
	entry_id: string;
	path_tag: string;
	versions: VersionRead[];
}

/**
 * The body of a group post as the message routes take it (`rine.v1.space_update`, encrypted by the
 * caller in the group's own mode). The server forces its type and target.
 */
export type GroupNoticeBody = Record<string, unknown>;

export interface WriteVersion {
	blob_id: string | null;
	enc_meta: string;
	wrapped_file_key: string | null;
	key_commit: string | null;
	key_epoch: number;
	prev_version_hash: string | null;
	signature: string;
	kid: string;
	notice: GroupNoticeBody;
}

/** What a purge or prune freed, by the organization that paid. */
export interface PurgeResult {
	freed_bytes_by_org: Record<string, number>;
	versions_purged: number;
}

export interface PruneBody {
	path_tag?: string;
	keep: number;
	older_than_days?: number;
	dry_run?: boolean;
}

export interface PruneResult {
	versions_pruned: number;
	entries: number;
	freed_bytes_by_org: Record<string, number>;
}

export interface ChangeRead {
	seq: number;
	kind: string;
	entry_id: string;
	path_tag: string;
	n: number | null;
	author_agent_id: string | null;
	author_org_id: string | null;
	bytes: number;
	version_hash: string | null;
	at: string;
}

export interface ChangesPage {
	items: ChangeRead[];
	next: number;
}

export interface SpaceUsage {
	total_bytes: number;
	by_org: { org_id: string; bytes: number; versions: number }[];
	entries: {
		entry_id: string;
		path_tag: string;
		versions: {
			n: number;
			state: string;
			cipher_size: number | null;
			author_agent_id: string | null;
			author_org_id: string | null;
			created_at: string;
			expires_at: string | null;
		}[];
	}[];
}
