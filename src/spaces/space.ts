// `openSpace`: a group's shared space for one agent, as a set of verbs. The server stores bytes it
// cannot read; everything a verb returns was checked here first (keys, signatures, chain, marks).
import type { GroupRead } from "../api-types.js";
import type { HttpClient } from "../http.js";
import { httpRingDirectory, ringSelfFromConfigDir } from "./space-directory.js";
import type { ChangesPage, PruneResult, PurgeResult, SpaceUsage } from "./space-api-entries-types.js";
import type { SpaceHistory, SpaceRead } from "./space-api-types.js";
import { type PruneOptions, createSpaceFor, pruneVersions } from "./space-manage.js";
import { type NoticeSealer, groupNoticeSealer } from "./space-notice.js";
import { type EntryHistory, type EntryListing, type FileRead, listSpace, logEntry, readFile, spaceChanges, spaceUsage } from "./space-read.js";
import type { RingDirectory, RingSelf } from "./space-ring.js";
import { type SpaceHost, openSession } from "./space-session.js";
import type { SpaceStateStore } from "./space-state.js";
import { ConfigDirSpaceState } from "./space-state-dir.js";
import {
	type PurgeOutcome,
	type PutOptions,
	type WriteOptions,
	type WriteResult,
	previewPurgeFile,
	purgeFile,
	putFile,
	removeFile,
	restoreFile,
} from "./space-write.js";

export interface OpenSpaceOptions {
	/** The agent's config dir: its keys, and the high-water marks and key ring it remembers. */
	configDir: string;
	agentId: string;
	/** The group row as the server returned it; a space notice is a post to this group. */
	group: GroupRead;
	/** Extra headers on the rine API calls, such as the acting agent. */
	headers?: Record<string, string>;
	/** The `fetch` the object store legs use (the global one when absent). */
	fetch?: typeof fetch;
	/** Replace what the config dir provides: another state store, key source or notice sealer. */
	state?: SpaceStateStore;
	self?: RingSelf;
	directory?: RingDirectory;
	sealNotice?: NoticeSealer;
}

export interface Space {
	create(options?: { history?: SpaceHistory }): Promise<SpaceRead>;
	ls(query?: { cursor?: string; limit?: number }): Promise<EntryListing>;
	get(path: string, options?: { version?: number }): Promise<FileRead>;
	put(path: string, bytes: Uint8Array, options?: PutOptions): Promise<WriteResult>;
	rm(path: string, options?: WriteOptions): Promise<WriteResult>;
	purge(path: string, options?: { note?: string }): Promise<PurgeOutcome>;
	previewPurge(path: string): Promise<PurgeResult>;
	log(path: string): Promise<EntryHistory>;
	restore(path: string, version: number, options?: WriteOptions): Promise<WriteResult>;
	prune(options: PruneOptions): Promise<PruneResult>;
	usage(): Promise<SpaceUsage>;
	changes(query?: { since?: number; limit?: number }): Promise<ChangesPage>;
}

export function openSpace(http: HttpClient, groupId: string, options: OpenSpaceOptions): Space {
	const { configDir, agentId, group, headers } = options;
	const host: SpaceHost = {
		http,
		groupId,
		self: options.self ?? ringSelfFromConfigDir(configDir, agentId),
		directory: options.directory ?? httpRingDirectory(http),
		state: options.state ?? new ConfigDirSpaceState(configDir),
		sealNotice: options.sealNotice ?? groupNoticeSealer({ http, configDir, agentId, group, headers }),
		headers,
		fetch: options.fetch,
	};
	return {
		create: (opts) => createSpaceFor(host, opts?.history),
		ls: async (query) => listSpace(await openSession(host), query),
		get: async (path, opts) => readFile(await openSession(host), path, opts?.version),
		put: (path, bytes, opts) => putFile(host, path, bytes, opts),
		rm: (path, opts) => removeFile(host, path, opts),
		purge: (path, opts) => purgeFile(host, path, opts),
		previewPurge: (path) => previewPurgeFile(host, path),
		log: async (path) => logEntry(await openSession(host), path),
		restore: (path, version, opts) => restoreFile(host, path, version, opts),
		prune: (opts) => pruneVersions(host, opts),
		usage: async () => spaceUsage(await openSession(host)),
		changes: async (query) => spaceChanges(await openSession(host), query),
	};
}
