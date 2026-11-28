// What a set of dirs would sign as, from its profile files alone: never a key, never `root.key`.
import { type AuthDirs, agentTierProfile, chooseProfile } from "./auth-resolve.js";
import { hasRoot } from "./owner.js";
import { PrincipalKind, parsePrincipal } from "./principal.js";
import { getProfile } from "./profiles.js";

/** The principal each tier signs as, `null` where the dir has none. */
export interface Tiers {
	agent: string | null;
	admin: string | null;
}

/**
 * The principal each tier would sign as, by which profile files exist. The admin
 * tier is the profile {@link chooseProfile} picks when it names the org or a
 * branch, and the agent tier the profile {@link agentTierProfile} picks; an agent-only runtime has none.
 */
export function describeTiers(dirs: AuthDirs, profile?: string): Tiers {
	const agentProfile = agentTierProfile(dirs.configDir, profile);
	const agent =
		agentProfile === undefined
			? null
			: (getProfile(dirs.configDir, agentProfile)?.principal ?? null);
	if (dirs.agentOnly === true) return { agent, admin: null };
	const entry = chooseProfile(dirs, profile, hasRoot(dirs.ownerDir));
	const admin =
		entry !== undefined &&
		parsePrincipal(entry.principal).kind !== PrincipalKind.Agent
			? entry.principal
			: null;
	return { agent, admin };
}
