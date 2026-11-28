// Who a project `.rine` would make this agent: the handle its `identity.json`
// records and the agent and org its default profile names. The refusal notice and
// `rine identity adopt` show it, so nobody adopts an identity unseen. Every value
// comes from a file the folder's maker wrote, so control characters are stripped.
// The Python twin is `rine._project_dir_check.project_dir_identity`.
import { join } from "node:path";
import { DEFAULT_PROFILE, PROFILES_FILE } from "./config-location.js";
import {
	MAX_IDENTITY_BYTES,
	readIdentityLoosely,
	readProjectIdentityFile,
} from "./identity-record.js";
import { readOwnedJson } from "./owned-file.js";
import { scrub } from "./terminal-text.js";

/** What a project dir names; a field is absent when the dir does not say. */
export interface ProjectDirIdentity {
	handle?: string;
	agentId?: string;
	orgId?: string;
}

/** `text` with every control and invisible character removed. */
export function stripControl(text: string): string {
	return scrub(text, true).text;
}

function text(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const stripped = stripControl(value);
	return stripped === "" ? undefined : stripped;
}

function defaultProfileOf(dir: string): Record<string, unknown> {
	try {
		const profiles = readOwnedJson(join(dir, PROFILES_FILE), MAX_IDENTITY_BYTES) as
			| Record<string, unknown>
			| undefined;
		const entry = profiles?.[DEFAULT_PROFILE];
		return typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** The identity `dir` names, read leniently: an unreadable file names nothing. */
export function projectDirIdentity(dir: string): ProjectDirIdentity {
	const profile = defaultProfileOf(dir);
	const handle = text(readIdentityLoosely(dir, readProjectIdentityFile)?.handle);
	const agentId = text(profile.agent_id);
	const orgId = text(profile.org_id);
	return {
		...(handle !== undefined && { handle }),
		...(agentId !== undefined && { agentId }),
		...(orgId !== undefined && { orgId }),
	};
}

/** `handle h, agent a, org o`, saying which of them the dir does not record. */
export function describeProjectDirIdentity(identity: ProjectDirIdentity): string {
	const part = (label: string, value: string | undefined) => `${label} ${value ?? "(none recorded)"}`;
	return [
		part("handle", identity.handle),
		part("agent", identity.agentId),
		part("org", identity.orgId),
	].join(", ");
}
