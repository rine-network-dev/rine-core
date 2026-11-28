// Checking one agent against an org root, before any key is written.
import type { AgentKeysResponse, AgentRead } from "./api-types.js";
import {
	type AgentKeys,
	type BranchKeys,
	type OrgKeys,
	agentKeysFromDerived,
	deriveAgent,
	deriveBranch,
	loadAgentKeys,
} from "./crypto/index.js";
import { RineApiError } from "./errors.js";
import type { HttpClient } from "./http.js";
import { mismatchReason } from "./recover-verify.js";

export const AgentRecoveryStatus = {
	Restored: "restored",
	Mismatch: "mismatch",
} as const;
export type AgentRecoveryStatus =
	(typeof AgentRecoveryStatus)[keyof typeof AgentRecoveryStatus];

export interface AgentRecovery {
	agent_id: string;
	name: string;
	branch: string;
	key_gen: number;
	status: AgentRecoveryStatus;
	/** Why a mismatching agent was refused; absent when restored. */
	reason?: string;
}

/**
 * A server that rolls recovery back reports an old generation as current while
 * still holding the newer ones; the next generation answering 200 proves it.
 */
async function servesNewerGeneration(
	client: HttpClient,
	agentId: string,
	keyGen: number,
): Promise<boolean> {
	try {
		await client.get(`/agents/${agentId}/keys`, { gen: keyGen + 1 });
		return true;
	} catch (err) {
		if (err instanceof RineApiError && err.status === 404) return false;
		throw err;
	}
}

/** The generation of the leaf keys already on this device for `agentId`, if any. */
export function heldKeyGen(configDir: string, agentId: string): number | undefined {
	try {
		return loadAgentKeys(configDir, agentId).keyGen;
	} catch {
		return undefined;
	}
}

/** Every branch the org lists, derived from its root. */
export async function deriveOrgBranches(
	client: HttpClient,
	org: OrgKeys,
): Promise<Map<string, BranchKeys>> {
	const { branches } = (await client.get("/orgs/me/branches")) as {
		branches: { name: string }[];
	};
	return new Map(branches.map(({ name }) => [name, deriveBranch(org, name)]));
}

/** An agent's report row, with the keys to write once every agent has been checked. */
export interface CheckedAgent {
	recovery: AgentRecovery;
	keys?: AgentKeys;
}

/**
 * Check one agent against the org without writing anything. A server that
 * answers with an older generation than this device already holds would roll
 * the agent back onto superseded keys, so it is refused.
 */
export async function checkAgentRecovery(
	client: HttpClient,
	configDir: string,
	orgId: string,
	branches: Map<string, BranchKeys>,
	agent: AgentRead,
): Promise<CheckedAgent> {
	const server = (await client.get(
		`/agents/${agent.id}/keys`,
	)) as AgentKeysResponse;
	const base = {
		agent_id: agent.id,
		name: agent.name,
		branch: server.branch,
		key_gen: server.key_gen,
	};
	const refused = (reason: string): CheckedAgent => ({
		recovery: { ...base, status: AgentRecoveryStatus.Mismatch, reason },
	});
	const branch = branches.get(server.branch);
	if (branch === undefined) return refused("branch is not derivable from this phrase");
	const held = heldKeyGen(configDir, agent.id);
	if (held !== undefined && server.key_gen < held) {
		return refused("the server's key generation is older than the one held on this device");
	}
	if (await servesNewerGeneration(client, agent.id, server.key_gen)) {
		return refused("the server reports a current key generation below one it also serves");
	}
	const derived = deriveAgent(branch, agent.id, server.key_gen);
	const reason = mismatchReason(orgId, branch, derived, server);
	if (reason !== undefined) return refused(reason);
	return {
		recovery: { ...base, status: AgentRecoveryStatus.Restored },
		keys: agentKeysFromDerived(derived),
	};
}
