// Where key material lives and which principal a dir acts as.
import * as fs from "node:fs";
import { join } from "node:path";
import { loadBranchSecrets } from "./branch-files.js";
import {
	type BranchKeys,
	type OrgKeys,
	deriveBranch,
	deriveOrg,
} from "./crypto/derive.js";
import { OWNER_DIR_ENV, hasRoot, loadRoot } from "./owner.js";
import { loadProfiles } from "./profiles.js";
import { CANONICAL_UUID_RE } from "./uuid.js";

export interface CustodyDirs {
	/** The runtime config dir: agent/branch profiles, leaf keys, branch key files. */
	configDir: string;
	/** The owner dir: `root.key`, the phrase, the org profile. */
	ownerDir: string;
	/** Always absent: tells these dirs apart from the agent-only form in `AuthDirs`. */
	agentOnly?: false;
}

/** Where custody is read from: the owner dir when there is one, else the config dir's branch key files. */
export type CustodyReadDirs = Pick<CustodyDirs, "configDir"> & {
	ownerDir?: string;
};

/** An org's identity and the branch it signs under, enough to mint or rotate agents. */
export interface Custody {
	orgId: string;
	branch: BranchKeys;
}

/** The org derived from `root.key`, or undefined for a dir without one. */
export function loadOrgFromOwner(ownerDir: string): OrgKeys | undefined {
	const root = loadRoot(ownerDir);
	return root === undefined ? undefined : deriveOrg(root);
}

/** This runtime holds neither the org root nor the delegate's key files for `branch`. */
export class NoCustodyError extends Error {
	constructor(
		readonly branch: string,
		readonly configDir: string,
		/** Undefined when this runtime reads no owner directory (agent-only). */
		readonly ownerDir: string | undefined,
	) {
		const lead =
			ownerDir === undefined
				? `This runtime reads no owner directory and has no key for branch '${branch}' in ${configDir}`
				: `There is no org root in ${ownerDir} and no key for branch '${branch}' in ${configDir}`;
		const fix =
			ownerDir === undefined
				? "Run it where the org root lives."
				: `Run it where the org root lives, or point ${OWNER_DIR_ENV} at it.`;
		super(`${lead}, so this runtime cannot create an agent or rotate its keys. ${fix}`);
		this.name = "NoCustodyError";
	}
}

/** The branch a delegate's key files and profile hold, or undefined when either is missing. */
function heldCustody(configDir: string, branch: string): Custody | undefined {
	const held = loadBranchSecrets(configDir, branch);
	const orgId = Object.values(loadProfiles(configDir)).find((entry) => entry.branch === branch)?.org_id;
	return held === undefined || orgId === undefined ? undefined : { orgId, branch: held };
}

/**
 * Custody of `branch`: derived from `root.key` when the owner dir has one, else
 * from the delegate's `branch/<name>/*.key` files plus the org id its profile names.
 * Throws {@link NoCustodyError} when it has neither.
 */
export function loadCustody(dirs: CustodyReadDirs, branch: string): Custody {
	const org =
		dirs.ownerDir === undefined ? undefined : loadOrgFromOwner(dirs.ownerDir);
	if (org !== undefined) {
		return { orgId: org.orgId, branch: deriveBranch(org, branch) };
	}
	const held = heldCustody(dirs.configDir, branch);
	if (held === undefined) throw new NoCustodyError(branch, dirs.configDir, dirs.ownerDir);
	return held;
}

/**
 * The question {@link loadCustody} asks, answered before any request and without
 * deriving the org: an org root in the owner dir, or the delegate's branch keys.
 */
export function assertCustody(dirs: CustodyReadDirs, branch: string): void {
	if (dirs.ownerDir !== undefined && hasRoot(dirs.ownerDir)) return;
	if (heldCustody(dirs.configDir, branch) === undefined) {
		throw new NoCustodyError(branch, dirs.configDir, dirs.ownerDir);
	}
}

/** Agent ids whose leaf keys this config dir holds. */
export function localAgentIds(configDir: string): string[] {
	try {
		return fs
			.readdirSync(join(configDir, "keys"))
			.filter((id) => CANONICAL_UUID_RE.test(id));
	} catch {
		return [];
	}
}
