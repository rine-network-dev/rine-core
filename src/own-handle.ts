// The handle of the agent a config dir signs as, for a dir that never recorded one.
import type { AgentRead } from "./api-types.js";
import type { ResolvedAuth } from "./auth-resolve.js";
import { HttpClient } from "./http.js";
import { getOrRefreshToken } from "./token.js";

/** What {@link createHandleLearner} keeps per agent profile. */
interface Learned {
	agentId?: string;
	handle?: string;
	pending: Promise<void>;
}

export interface HandleLearner {
	/** The handle {@link HandleLearner.learn} found for `own`, once it has finished. */
	learned: (own: ResolvedAuth) => string | undefined;
	/** Ask the server for `own`'s handle, once per agent profile. A failure is not remembered. */
	learn: (own: ResolvedAuth) => Promise<void>;
}

/**
 * Onboarding writes no handle into the dir (only `rine identity new` and `adopt` write
 * `identity.json`), so a client told to act as its own agent by handle or bare name could
 * not tell that name from a sibling's. It reads the handle once from the agent's own
 * `GET /agents/{id}`, signed as the agent, and keeps it per agent id: a token refresh
 * re-reads the key files into a new `ResolvedAuth` for the same agent, which keeps its handle.
 */
export function createHandleLearner(apiUrl: string, refreshMargin?: number): HandleLearner {
	let current: Learned | undefined;
	const entryOf = (own: ResolvedAuth): Learned | undefined => (current?.agentId === own.agentId ? current : undefined);
	return {
		learned: (own) => entryOf(own)?.handle,
		learn: (own) => {
			const known = entryOf(own);
			if (known !== undefined) return known.pending;
			const http = new HttpClient({
				apiUrl,
				tokenFn: (force) => getOrRefreshToken(own.cacheDir, apiUrl, own.signer, { force, refreshMargin }),
			});
			const entry: Learned = { agentId: own.agentId, pending: Promise.resolve() };
			entry.pending = (http.get(`/agents/${own.agentId}`) as Promise<AgentRead>).then(
				(agent) => {
					entry.handle = agent.handle ?? undefined;
				},
				(err: unknown) => {
					if (current === entry) current = undefined;
					throw err;
				},
			);
			current = entry;
			return entry.pending;
		},
	};
}
