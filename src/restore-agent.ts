// Taking an existing org agent over into a config dir: its keys are re-derived from
// the org root and checked against the server (never copied from another dir), then
// its profile is written and its closed-group seats are taken again.
import * as fs from "node:fs";
import { join } from "node:path";
import { fetchAgents, findInAgents } from "./acting-roster.js";
import type { AgentRead } from "./api-types.js";
import { DEFAULT_PROFILE } from "./config-location.js";
import { type OrgKeys, saveAgentKeys } from "./crypto/index.js";
import { pinsFor } from "./crypto/key-pins.js";
import { validatePathId } from "./crypto/keys.js";
import type { HttpClient } from "./http.js";
import { PrincipalKind, principalString } from "./principal.js";
import { addProfileIfAbsent } from "./profiles.js";
import {
	AgentRecoveryStatus,
	checkAgentRecovery,
	deriveOrgBranches,
} from "./recover-agent.js";
import { type GroupReseat, reseatClosedGroups } from "./recover-reseat.js";

/** The org agent `ref` names (id in any case, name or handle); throws when the org has none. */
export async function findOrgAgent(
	client: HttpClient,
	ref: string,
): Promise<AgentRead> {
	const agents = await fetchAgents(client);
	const id =
		agents.find((a) => a.id.toLowerCase() === ref.toLowerCase())?.id ??
		findInAgents(agents, ref);
	const agent = agents.find((a) => a.id === id);
	if (agent === undefined) throw new Error(`No agent '${ref}' in this org`);
	return agent;
}

/**
 * Own the restored agents on this device: this client then trusts their key
 * chains as its own, and the closed groups they held a seat in are reseated.
 */
export async function seatRestoredAgents(
	client: HttpClient,
	configDir: string,
	agentIds: readonly string[],
): Promise<GroupReseat[]> {
	for (const agentId of agentIds) pinsFor(client).ownAgentIds.add(agentId);
	return reseatClosedGroups(client, configDir, agentIds);
}

/**
 * Take `agent` over in `target` as its default profile. Throws when its keys do
 * not match `org`'s derivation or the server's record; nothing is written then.
 */
export async function restoreAgentInto(
	client: HttpClient,
	org: OrgKeys,
	target: string,
	agent: AgentRead,
): Promise<{ closedGroups: GroupReseat[]; branch: string }> {
	const branches = await deriveOrgBranches(client, org);
	const { recovery, keys } = await checkAgentRecovery(
		client,
		target,
		org.orgId,
		branches,
		agent,
	);
	if (recovery.status !== AgentRecoveryStatus.Restored || keys === undefined) {
		throw new Error(
			`Cannot take over ${agent.name}: ${recovery.reason ?? "its keys do not match this org"}`,
		);
	}
	saveAgentKeys(target, agent.id, keys);
	addProfileIfAbsent(target, DEFAULT_PROFILE, {
		org_id: org.orgId,
		principal: principalString({
			kind: PrincipalKind.Agent,
			agentId: agent.id,
		}),
		branch: recovery.branch,
		agent_id: agent.id,
	});
	const closedGroups = await seatRestoredAgents(client, target, [agent.id]);
	return { closedGroups, branch: recovery.branch };
}

/** Delete `agentId`'s keys from `configDir`: the source half of moving an agent. */
export function removeAgentKeys(configDir: string, agentId: string): void {
	validatePathId(agentId, "agent ID");
	fs.rmSync(join(configDir, "keys", agentId), { recursive: true, force: true });
}
