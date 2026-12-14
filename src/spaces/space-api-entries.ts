// The space routes of entries: list, log, write, purge, prune, changes, usage. One typed call per
// route. Verifying what comes back is `verifyListing`'s job, never this layer's.
import { canonicalUuid } from "../crypto/derive-read.js";
import type { HttpClient } from "../http.js";
import { withSpaceErrors } from "./space-api-errors.js";
import type { SpaceApiOptions } from "./space-api.js";
import type {
	ChangesPage,
	EntryLog,
	EntryPage,
	PruneBody,
	PruneResult,
	PurgeResult,
	SpaceUsage,
	VersionRead,
	WriteVersion,
} from "./space-api-entries-types.js";

/** `If-Match: "<n>"` on a write over an existing entry, or `If-None-Match: *` to create one. */
export type WritePrecondition =
	| { type: "match"; n: number }
	| { type: "create" };

const PATH_TAG = /^[A-Za-z0-9_-]{43}$/;

function tagOf(pathTag: string): string {
	if (!PATH_TAG.test(pathTag)) throw new Error("space: not a path tag");
	return pathTag;
}

function preconditionHeaders(
	precondition: WritePrecondition,
	headers: Record<string, string> | undefined,
): Record<string, string> {
	return precondition.type === "match"
		? { ...headers, "If-Match": `"${precondition.n}"` }
		: { ...headers, "If-None-Match": "*" };
}

/** `GET …/space/entries`: the entries with their current version. */
export async function listEntries(
	http: HttpClient,
	groupId: string,
	query: { cursor?: string; limit?: number } = {},
	options: SpaceApiOptions = {},
): Promise<EntryPage> {
	const gid = canonicalUuid(groupId, "group id");
	const params: Record<string, string | number> = {};
	if (query.cursor !== undefined) params.cursor = query.cursor;
	if (query.limit !== undefined) params.limit = query.limit;
	return (await withSpaceErrors(
		http.get(`/groups/${gid}/space/entries`, params, options.headers),
	)) as EntryPage;
}

/**
 * `GET …/space/entries/{path_tag}`: the log of one entry. `all` (the default) is what a verifier
 * needs, because the tombstone rows of `live` carry chain links.
 */
export async function getEntry(
	http: HttpClient,
	groupId: string,
	pathTag: string,
	versions: "all" | "live" = "all",
	options: SpaceApiOptions = {},
): Promise<EntryLog> {
	const gid = canonicalUuid(groupId, "group id");
	const tag = tagOf(pathTag);
	return (await withSpaceErrors(
		http.get(`/groups/${gid}/space/entries/${tag}`, { versions }, options.headers),
	)) as EntryLog;
}

/** `PUT …/space/entries/{path_tag}`: a signed version with its notice. */
export async function putEntry(
	http: HttpClient,
	groupId: string,
	pathTag: string,
	precondition: WritePrecondition,
	body: WriteVersion,
	options: SpaceApiOptions = {},
): Promise<VersionRead> {
	const gid = canonicalUuid(groupId, "group id");
	const tag = tagOf(pathTag);
	return (await withSpaceErrors(
		http.put(
			`/groups/${gid}/space/entries/${tag}`,
			body,
			preconditionHeaders(precondition, options.headers),
		),
	)) as VersionRead;
}

/** `POST …/entries/{path_tag}/purge`: a signed tombstone with its notice; the purge itself is irreversible. */
export async function purgeEntry(
	http: HttpClient,
	groupId: string,
	pathTag: string,
	body: WriteVersion,
	options: SpaceApiOptions = {},
): Promise<PurgeResult> {
	const gid = canonicalUuid(groupId, "group id");
	const tag = tagOf(pathTag);
	return (await withSpaceErrors(
		http.post(`/groups/${gid}/space/entries/${tag}/purge`, body, options.headers),
	)) as PurgeResult;
}

/** The purge route with `?dry_run=true`: what a purge would free, with no body and no effect. */
export async function previewPurge(
	http: HttpClient,
	groupId: string,
	pathTag: string,
	options: SpaceApiOptions = {},
): Promise<PurgeResult> {
	const gid = canonicalUuid(groupId, "group id");
	const tag = tagOf(pathTag);
	const path = `/groups/${gid}/space/entries/${tag}/purge?dry_run=true`;
	return (await withSpaceErrors(http.post(path, undefined, options.headers))) as PurgeResult;
}

/** `POST …/space/prune`. */
export async function pruneSpace(
	http: HttpClient,
	groupId: string,
	body: PruneBody,
	options: SpaceApiOptions = {},
): Promise<PruneResult> {
	const gid = canonicalUuid(groupId, "group id");
	return (await withSpaceErrors(
		http.post(`/groups/${gid}/space/prune`, body, options.headers),
	)) as PruneResult;
}

/** `GET …/space/changes`: the change feed after sequence number `since`. */
export async function getChanges(
	http: HttpClient,
	groupId: string,
	query: { since?: number; limit?: number } = {},
	options: SpaceApiOptions = {},
): Promise<ChangesPage> {
	const gid = canonicalUuid(groupId, "group id");
	const params: Record<string, number> = {};
	if (query.since !== undefined) params.since = query.since;
	if (query.limit !== undefined) params.limit = query.limit;
	return (await withSpaceErrors(
		http.get(`/groups/${gid}/space/changes`, params, options.headers),
	)) as ChangesPage;
}

/** `GET …/space/usage`. */
export async function getSpaceUsage(
	http: HttpClient,
	groupId: string,
	options: SpaceApiOptions = {},
): Promise<SpaceUsage> {
	const gid = canonicalUuid(groupId, "group id");
	return (await withSpaceErrors(
		http.get(`/groups/${gid}/space/usage`, undefined, options.headers),
	)) as SpaceUsage;
}
