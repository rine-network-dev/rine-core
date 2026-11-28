import type { AgentRead } from "./api-types.js";

/** What `/whoami` said about the acting agent's `human_oversight`. */
export const OversightState = {
	Required: "required",
	NotRequired: "not-required",
	/** The read failed, or named no agent: treated as required, so a failure never loosens the lock. */
	Unreadable: "unreadable",
} as const;
export type OversightState =
	(typeof OversightState)[keyof typeof OversightState];

/**
 * The acting agent's oversight, from the agents `/whoami` listed. The own agent is
 * found by `agentId`; without one, the only agent listed is the own one. No match
 * (a different principal, or several agents and no id) is {@link OversightState.Unreadable},
 * never the first agent's flag, so a corner case asks and never loosens the lock.
 */
export function actingAgentOversight(
	agents: readonly Pick<AgentRead, "id" | "human_oversight">[],
	agentId: string | null | undefined,
): OversightState {
	const own =
		agentId == null
			? agents.length === 1
				? agents[0]
				: undefined
			: agents.find((agent) => agent.id === agentId);
	if (own === undefined) return OversightState.Unreadable;
	return own.human_oversight
		? OversightState.Required
		: OversightState.NotRequired;
}
