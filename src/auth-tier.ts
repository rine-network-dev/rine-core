// Per-operation signing: each request signs as the least principal that may make it.
import {
	AgentOnlyOwnerDirError,
	type AuthDirs,
	type ResolvedAuth,
	resolveAuth,
	resolveTierAgentAuth,
} from "./auth-resolve.js";
import { AGENT_ONLY_ENV } from "./consent-env.js";
import { foundOnce } from "./found-once.js";
import type { LocalAgent, TokenFn } from "./http-options.js";
import { localAgentIds } from "./custody.js";
import { readIdentityFile } from "./identity-record.js";
import { namesLocalAgent, namesLocalAgentBare } from "./local-agent.js";
import { createHandleLearner } from "./own-handle.js";
import { Tier, type TokenScope } from "./route-tier.js";
import { getOrRefreshToken } from "./token.js";
import { UUID_RE_ANY_CASE } from "./uuid.js";

export const ADMIN_TIER_UNAVAILABLE =
	"This operation needs the org or branch principal, and an agent-only runtime " +
	`(${AGENT_ONLY_ENV}, agentOnly, or RINE_MCP_ADMIN=0 in the MCP server) signs only as its own agent. ` +
	"Run it from a runtime that holds the org's custody, for example the rine CLI.";

/** The two agents of a sibling refusal: the runtime's own, and the value it was told to act as. */
export interface SiblingNamed {
	ownAgent: string;
	named: string;
	/** A bare name, which an agent-only runtime cannot check: it holds no roster. */
	unverified?: boolean;
}

/** The refusal of a configured agent that is not this runtime's own: both agents, in one sentence. */
export function siblingRefusal({ ownAgent, named, unverified }: SiblingNamed): string {
	if (unverified === true) {
		return `This client acts only as ${ownAgent}; an agent-only client checks an agent by handle or UUID, so give one of those instead of ${named}.`;
	}
	return `This client acts only as ${ownAgent}; the configured agent ${named} is not that agent.`;
}

/**
 * An admin-tier request from an agent-only runtime.
 *
 * Its message is the whole refusal, so every surface prints `error.message`. When the
 * request acted as an agent the runtime was told to act as (`agent`, or `RINE_AGENT`)
 * and that agent is not its own, `ownAgent` and `named` say which two they were and the
 * message is `siblingRefusal`; a bare name on a rung with no lookup (constructor,
 * `withAgent`) is `unverified` and the sentence asks for a handle or UUID. Otherwise the
 * message is `ADMIN_TIER_UNAVAILABLE`. The Python twin is
 * `rine.errors.AdminTierUnavailableError`.
 */
export class AdminTierUnavailableError extends Error {
	readonly ownAgent: string | undefined;
	readonly named: string | undefined;
	readonly unverified: boolean;

	constructor(sibling?: SiblingNamed) {
		super(sibling === undefined ? ADMIN_TIER_UNAVAILABLE : siblingRefusal(sibling));
		this.name = "AdminTierUnavailableError";
		this.ownAgent = sibling?.ownAgent;
		this.named = sibling?.named;
		this.unverified = sibling?.unverified === true;
	}
}

/** What a client needs from {@link createTierTokenFn}. */
export interface TierAuth {
	tokenFn: TokenFn;
	/** False under `RINE_TOKEN`: a static token cannot be re-minted. */
	canRefresh: boolean;
	/** The dir's own agent (the `localAgent` client option); undefined under `RINE_TOKEN`. */
	localAgent: () => LocalAgent | undefined;
	/** The agent tier's identity, or undefined when the dir holds no agent profile. Never reads the root. */
	agentAuth: () => ResolvedAuth | undefined;
	/** The admin tier's identity (`resolveAuth`, owner-first). Loads the root. */
	adminAuth: () => ResolvedAuth | undefined;
	/** Forget what was resolved, so the next request looks again (after an onboarding). */
	reset: () => void;
}

/**
 * The one token builder for a client that signs per operation.
 *
 * - Agent tier: the agent `profile` names in the config dir, else its `default`
 *   agent. It never reads the owner dir.
 * - Admin tier: `resolveAuth(dirs, profile)`, resolved on the first admin request.
 *   An agent-tier request falls to it when its `X-Rine-Agent` names another agent
 *   or the dir holds no agent profile.
 * - An agent-only runtime refuses the admin tier with {@link AdminTierUnavailableError}.
 * - `RINE_TOKEN` answers every scope and is never refreshed.
 *
 * Tokens are cached per principal, so the agent's and the org's never collide.
 */
export function createTierTokenFn(
	dirs: AuthDirs,
	apiUrl: string,
	profile?: string,
	opts: { refreshMargin?: number } = {},
): TierAuth {
	const agentOnly = dirs.agentOnly === true;
	if (agentOnly && dirs.ownerDir !== undefined) throw new AgentOnlyOwnerDirError();
	const envToken = process.env.RINE_TOKEN || undefined;
	const agent = foundOnce(() => resolveTierAgentAuth(dirs.configDir, profile));
	const admin = foundOnce(() => (agentOnly ? undefined : resolveAuth(dirs, profile)));

	const handles = createHandleLearner(apiUrl, opts.refreshMargin);
	// The handle is read from identity.json, else learned from the server, once per agent id:
	// a refused token re-reads the key files into a new ResolvedAuth for the same agent.
	let cachedLocal: { auth: ResolvedAuth; local: LocalAgent } | undefined;
	const localAgent = (): LocalAgent | undefined => {
		const own = envToken === undefined ? agent.get() : undefined;
		if (own?.agentId === undefined) return undefined;
		if (cachedLocal?.auth !== own) {
			const handle = readIdentityFile(dirs.configDir)?.handle ?? handles.learned(own);
			cachedLocal = { auth: own, local: { agentId: own.agentId, ...(handle !== undefined && { handle }) } };
		}
		return cachedLocal.local;
	};

	/** The agent the request acts as: its header, else a path agent whose keys this dir holds. */
	const actingAgent = (scope: TokenScope): string | undefined => {
		if (scope.actor !== undefined || scope.pathAgent === undefined) return scope.actor;
		return localAgentIds(dirs.configDir).includes(scope.pathAgent) ? scope.pathAgent : undefined;
	};

	/** Whether the request acts as the dir's own agent: no actor, or its id, handle or bare name. */
	const actsAsOwn = (scope: TokenScope): boolean => {
		const actor = actingAgent(scope);
		if (actor === undefined) return true;
		const local = localAgent();
		return local !== undefined && (namesLocalAgent(local, actor) || namesLocalAgentBare(local, actor));
	};

	/** The refusal of an admin-tier request: one acting as another agent names both agents. */
	const adminRefusal = (scope: TokenScope): AdminTierUnavailableError => {
		const named = actingAgent(scope);
		const local = localAgent();
		if (scope.tier !== Tier.Agent || named === undefined || local === undefined) {
			return new AdminTierUnavailableError();
		}
		const unverified = !named.includes("@") && !UUID_RE_ANY_CASE.test(named);
		return new AdminTierUnavailableError({ ownAgent: local.handle ?? local.agentId, named, unverified });
	};

	const signerFor = (scope: TokenScope): ResolvedAuth | undefined => {
		const own = agent.get();
		if (scope.tier === Tier.Agent) {
			if (own !== undefined && actsAsOwn(scope)) return own;
			if (own === undefined && agentOnly) return undefined;
		}
		if (agentOnly) throw adminRefusal(scope);
		return admin.get();
	};

	/** A handle or bare name can be the dir's own agent only once its handle is known. */
	const learnOwnHandle = async (scope: TokenScope): Promise<void> => {
		const actor = actingAgent(scope);
		const own = agent.get();
		const local = localAgent();
		if (scope.tier !== Tier.Agent || actor === undefined || own === undefined) return;
		if (local === undefined || local.handle !== undefined || UUID_RE_ANY_CASE.test(actor)) return;
		await handles.learn(own);
		cachedLocal = undefined;
	};

	const tokenFn: TokenFn = async (force, scope) => {
		if (envToken !== undefined) return envToken;
		await learnOwnHandle(scope);
		if (force) {
			// A refused token can mean the key rotated (rotateKeys, or another process):
			// re-read the key files rather than sign the refresh with a retired seed.
			const stale = signerFor(scope);
			agent.forget(stale);
			admin.forget(stale);
		}
		const auth = signerFor(scope);
		return getOrRefreshToken(auth?.cacheDir ?? dirs.configDir, apiUrl, auth?.signer, {
			force,
			refreshMargin: opts.refreshMargin,
		});
	};

	return {
		tokenFn,
		canRefresh: envToken === undefined,
		localAgent,
		agentAuth: agent.get,
		adminAuth: admin.get,
		reset: () => {
			agent.reset();
			admin.reset();
		},
	};
}
