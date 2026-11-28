import type { LocalAgent } from "./http-options.js";
import { normalizeHandle } from "./resolve-handle.js";

/**
 * True when `named` is the dir's own agent: its id in any case, or its handle in
 * either spelling (short or full form). The one rule both the signing tier and
 * the acting-agent ladder use, so neither sends the agent's own name to the org.
 */
export function namesLocalAgent(local: LocalAgent, named: string): boolean {
	if (named.toLowerCase() === local.agentId.toLowerCase()) return true;
	return (
		local.handle !== undefined &&
		named.includes("@") &&
		normalizeHandle(named).toLowerCase() === normalizeHandle(local.handle).toLowerCase()
	);
}

/**
 * True when `named` is the bare name of the dir's own agent: the part of its handle
 * before the `@`, in any case. Only a client that cannot look the name up in the org's
 * roster (an agent-only constructor or `withAgent` rung) takes it as its own.
 */
export function namesLocalAgentBare(local: LocalAgent, named: string): boolean {
	const at = local.handle?.indexOf("@") ?? -1;
	if (local.handle === undefined || at < 1 || named.includes("@")) return false;
	return named.toLowerCase() === local.handle.slice(0, at).toLowerCase();
}
