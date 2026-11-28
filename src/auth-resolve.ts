// Which principal a set of dirs signs as.
import { type AssertionSigner, agentSigner } from "./assertion.js";
import { signerFor } from "./auth-signer.js";
import { DEFAULT_PROFILE } from "./config-location.js";
import type { OrgKeys } from "./crypto/derive.js";
import { loadAgentKeys } from "./crypto/keys.js";
import { type CustodyDirs, loadOrgFromOwner } from "./custody.js";
import { type Principal, PrincipalKind, parsePrincipal } from "./principal.js";
import { getProfile } from "./profiles.js";
import type { ProfileEntry } from "./types.js";

/**
 * The dirs of an agent runtime: it signs as the agent whose leaf keys the config
 * dir holds and never reads an owner dir, so a `root.key` on the host cannot make
 * it act as the org.
 */
export interface AgentOnlyDirs {
	configDir: string;
	ownerDir?: undefined;
	agentOnly: true;
}

/** What {@link resolveAuth} reads an identity from. */
export type AuthDirs = CustodyDirs | AgentOnlyDirs;

export const AGENT_ONLY_OWNER_DIR =
	"An agent-only runtime takes no owner directory: it never reads one.";

/** Dirs asked for an agent-only runtime and for an owner dir at once. */
export class AgentOnlyOwnerDirError extends Error {
	constructor() {
		super(AGENT_ONLY_OWNER_DIR);
		this.name = "AgentOnlyOwnerDirError";
	}
}

export const ORG_CLAIM_MISMATCH =
	"The profile names an org that does not match its principal or root.";

export interface ResolvedAuth {
	signer: AssertionSigner;
	orgId: string | undefined;
	/** Where this principal's access token is cached: the owner dir for anything derived from `root.key`. */
	cacheDir: string;
	/**
	 * The one agent this principal can act as, set only for an agent principal:
	 * the server lets it act as nobody else, so an agent-scoped job (the escrow
	 * sweep) over a shared config dir must not touch a sibling's files with it.
	 */
	agentId?: string;
}

/**
 * The profile a dir acts as. A named profile is looked up in the runtime dir
 * first; the default profile prefers the org when the owner dir holds a
 * `root.key`. The owner dir's profile applies to a runtime dir only when both
 * name the same org, so a second org's runtime dir (an agent kit) is never
 * signed as the org whose root the host holds. The Python twin is
 * `_choose_profile`.
 */
export function chooseProfile(
	dirs: CustodyDirs,
	profile: string | undefined,
	hasOwner: boolean,
): ProfileEntry | undefined {
	const name = profile ?? DEFAULT_PROFILE;
	const runtime = getProfile(dirs.configDir, name);
	let owner = hasOwner ? getProfile(dirs.ownerDir, name) : undefined;
	if (
		owner !== undefined &&
		runtime !== undefined &&
		runtime.org_id !== owner.org_id
	)
		owner = undefined;
	return profile === undefined ? (owner ?? runtime) : (runtime ?? owner);
}

/**
 * Refuse a profile whose org id disagrees with what the key material proves.
 *
 * The profile's `org_id` becomes the org every own agent is pinned to, so it
 * must be the org the principal names and, when the key came from `root.key`,
 * the org that root derives. The Python twin is `_check_org_claim`.
 */
function checkOrgClaim(
	entry: ProfileEntry,
	principal: Principal,
	org: OrgKeys | undefined,
	fromRoot: boolean,
): void {
	if (
		principal.kind === PrincipalKind.Agent ||
		principal.kind === PrincipalKind.Delegate
	)
		return;
	if (
		principal.orgId !== entry.org_id ||
		(fromRoot && org !== undefined && org.orgId !== entry.org_id)
	) {
		throw new Error(ORG_CLAIM_MISMATCH);
	}
}

/**
 * The agent `profile` (default: `default`) names in `configDir`, signing with
 * the leaf keys that dir holds, or undefined when that profile is absent or is
 * not an `agent:` principal. Reads nothing outside `configDir`, so a `root.key`
 * on the host is never loaded. The Python twin is `resolve_agent_auth`.
 */
export function resolveAgentAuth(
	configDir: string,
	profile: string | undefined,
): ResolvedAuth | undefined {
	const entry = getProfile(configDir, profile ?? DEFAULT_PROFILE);
	if (entry === undefined) return undefined;
	const principal = parsePrincipal(entry.principal);
	if (principal.kind !== PrincipalKind.Agent) return undefined;
	return {
		signer: agentSigner(
			principal.agentId,
			loadAgentKeys(configDir, principal.agentId),
		),
		orgId: entry.org_id,
		cacheDir: configDir,
		agentId: principal.agentId,
	};
}

const isAgentProfile = (configDir: string, name: string): boolean => {
	const entry = getProfile(configDir, name);
	return (
		entry !== undefined &&
		parsePrincipal(entry.principal).kind === PrincipalKind.Agent
	);
};

/**
 * The profile the agent tier signs as: `profile` when it names an agent, else
 * `default` when that does, else none. The tier token function signs from it and
 * `describeTiers` reports it, so what is shown is what signs.
 */
export function agentTierProfile(
	configDir: string,
	profile: string | undefined,
): string | undefined {
	if (profile !== undefined && isAgentProfile(configDir, profile)) return profile;
	return isAgentProfile(configDir, DEFAULT_PROFILE) ? DEFAULT_PROFILE : undefined;
}

/** The agent-tier signer for {@link agentTierProfile}, or undefined when the dir has no agent profile. */
export function resolveTierAgentAuth(
	configDir: string,
	profile: string | undefined,
): ResolvedAuth | undefined {
	const name = agentTierProfile(configDir, profile);
	return name === undefined ? undefined : resolveAgentAuth(configDir, name);
}

function resolveAgentOnly(
	dirs: AgentOnlyDirs,
	profile: string | undefined,
): ResolvedAuth | undefined {
	if (dirs.ownerDir !== undefined) throw new AgentOnlyOwnerDirError();
	return resolveAgentAuth(dirs.configDir, profile);
}

/**
 * The signer for `profile`, or undefined when this dir holds no identity to act as.
 * An agent-only runtime resolves only an agent profile from the config dir and never
 * reads `root.key` or a branch key file, so any other principal resolves to nothing.
 */
export function resolveAuth(
	dirs: AuthDirs,
	profile?: string,
): ResolvedAuth | undefined {
	if (dirs.agentOnly === true) return resolveAgentOnly(dirs, profile);
	const org = loadOrgFromOwner(dirs.ownerDir);
	const entry = chooseProfile(dirs, profile, org !== undefined);
	if (entry === undefined) return undefined;
	const principal = parsePrincipal(entry.principal);
	const resolved = signerFor(principal, dirs, org);
	if (resolved === undefined) return undefined;
	checkOrgClaim(entry, principal, org, resolved.fromRoot);
	return {
		signer: resolved.signer,
		orgId: entry.org_id,
		cacheDir: resolved.fromRoot ? dirs.ownerDir : dirs.configDir,
		...(principal.kind === PrincipalKind.Agent && {
			agentId: principal.agentId,
		}),
	};
}
