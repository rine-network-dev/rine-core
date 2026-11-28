// The agent list an acting-agent value is resolved against, and the matcher.
import { ambiguousActorRefusal } from "./actor.js";
import type { AgentRead, ListResponse } from "./api-types.js";
import { AdminTierUnavailableError } from "./auth-tier.js";
import type { HttpClient } from "./http.js";
import { namesLocalAgent } from "./local-agent.js";
import { normalizeHandle } from "./resolve-handle.js";
import { Tier } from "./route-tier.js";

/** Fetch the org's agent list. Pure function — no caching. */
export async function fetchAgents(client: HttpClient): Promise<AgentRead[]> {
	const data = (await client.get("/agents")) as ListResponse<AgentRead>;
	return data.items;
}

/** What an agent-only runtime's agent list says: the agent tier lists the acting agent alone. */
export const AGENT_ONLY_LIST_NOTICE =
	"Agent-only runtime: this lists the acting agent only, not the whole org.";

/**
 * The tier of the `GET /agents` that lists the org's agents. Only the admin tier lists every
 * agent; the agent tier lists just itself, which is all an agent-only runtime can ask for.
 * The Python twin is `rine._acting_roster.org_roster_tier`.
 */
export function orgRosterTier(agentOnly: boolean): Tier | undefined {
	return agentOnly ? undefined : Tier.Admin;
}

/** The client whose `GET /agents` lists the org: the admin view, or `client` itself when agent-only. */
export function orgRosterClient(client: HttpClient, agentOnly: boolean): HttpClient {
	return orgRosterTier(agentOnly) === undefined ? client : client.asAdmin();
}

/**
 * The agent one actor value names, under whichever spelling it used, or `null`
 * when this org has nobody by that name or handle.
 *
 * 🔴 **The one matcher, and it answers rather than refusing.** A miss is a
 * verdict {@link resolveAgent} owns — on a one-agent org it falls back to that
 * agent, on any other roster it refuses — so wrapping a raiser in a `try` to
 * discover "no match" would make the fallback exception-driven control flow and
 * would swallow the ambiguity refusal below with it. The Python twin is
 * `rine-sdk/src/rine/_resolve.py::find_in_agents`.
 *
 * A bare name collects **every** match and refuses on more than one. A bare
 * name is not unique in an org — {@link ambiguousActorRefusal} documents the
 * four ways a duplicate is reachable on today's server — and this answer decides
 * which identity a request *acts as*, so a silent pick between two candidates is
 * a wrong identity rather than a slow one. That refusal is the one miss this
 * function still raises, because "two agents answer to this" is not a miss.
 *
 * Both spellings of a short-form handle match the stored one: the wanted handle
 * and each candidate go through {@link normalizeHandle} (`bot@acme` →
 * `bot@acme.rine.network`) before they are compared, so widening that rung did
 * not make the short form the one spelling that refuses. `handle` is nullable on
 * the wire — `POST /agents` mints one only when the org has a slug — and an
 * agent with no handle matches no handle.
 */
export function findInAgents(agents: AgentRead[], target: string): string | null {
	if (target.includes("@")) {
		const want = normalizeHandle(target).toLowerCase();
		const match = agents.find(
			(a) => a.handle && normalizeHandle(a.handle).toLowerCase() === want,
		);
		return match ? match.id : null;
	}
	const lower = target.toLowerCase();
	const matches = agents.filter((a) => a.name.toLowerCase() === lower);
	const first = matches[0];
	if (first === undefined) return null;
	if (matches.length > 1) throw new Error(ambiguousActorRefusal(matches, target));
	return first.id;
}

/**
 * The dir's own agent id when `named` is absent or names that agent by id or
 * handle: resolved from the config dir with no request. Undefined for a client
 * that does not sign per tier, or for any other value.
 */
export function localActorId(client: HttpClient, named: string | undefined): string | undefined {
	const local = client.localAgent();
	if (local === undefined) return undefined;
	return named === undefined || namesLocalAgent(local, named) ? local.agentId : undefined;
}

/**
 * The agents a named actor is resolved against. Under an agent principal
 * `GET /agents` lists only that agent, so a value it does not answer to is looked
 * up again through {@link HttpClient.asAdmin}: acting as a sibling is an admin
 * act, and an agent-only runtime refuses it there. A client that does not sign
 * per tier lists the org's agents once, as before.
 *
 * `listed` is a list the caller already fetched with this client, so a send that
 * also reads it for its recipient pays for one `GET /agents`, not two.
 *
 * An agent-only runtime's refusal names both agents
 * ({@link siblingRefusal}): its own, by handle else id,
 * and the value it was told to act as.
 */
export async function actingRoster(
	client: HttpClient,
	named: string | undefined,
	listed?: AgentRead[],
): Promise<AgentRead[]> {
	const agents = listed ?? (await fetchAgents(client));
	const local = client.localAgent();
	if (named === undefined || local === undefined) return agents;
	if (findInAgents(agents, named) !== null) return agents;
	try {
		return await fetchAgents(client.asAdmin());
	} catch (err) {
		if (!(err instanceof AdminTierUnavailableError)) throw err;
		throw new AdminTierUnavailableError({ ownAgent: local.handle ?? local.agentId, named });
	}
}
