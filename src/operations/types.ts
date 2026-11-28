// The operation catalog's vocabulary: which principal an operation needs and how risky it is.
import type { RouteTemplate } from "../admin-routes.js";

/** The principal an operation needs: the dir's agent, the org or a branch, or a read-only org viewer. */
export const OpTier = {
	Agent: "agent",
	Admin: "admin",
	Reader: "reader",
} as const;
export type OpTier = (typeof OpTier)[keyof typeof OpTier];

/** What an operation can cost, from least to most: it decides how every surface asks for consent. */
export const Risk = {
	Read: "read",
	SelfWrite: "self-write",
	/** A new public listing, a group create or join, a webhook or funnel hook. */
	Outward: "outward",
	Money: "money",
	/** Group delete, member remove, vote, reclaim, agent revoke, org erase. */
	Irreversible: "irreversible",
} as const;
export type Risk = (typeof Risk)[keyof typeof Risk];

/** The SDK method names an admin operation has under `client.admin`, in each language. */
export interface SdkAdminNames {
	ts: string;
	/** Absent where the Python SDK has no counterpart. */
	py?: string;
}

interface OperationFields {
	risk: Risk;
	/** The MCP tool name. */
	mcp?: string;
	/** The CLI command path, space-joined: `"group create"`. */
	cli?: string;
	/** Other command paths that run the same operation (`message send` for `send`). */
	cliAliases?: readonly string[];
	sdkAdmin?: SdkAdminNames;
}

/**
 * What a catalog file declares. An operation that calls fixed server routes names
 * them and its tier follows from the route table (`tierOfRoutes`); one that calls
 * none (a local operation on the config dir) names its tier.
 */
export type OperationDef = OperationFields &
	(
		| { routes: readonly RouteTemplate[]; tier?: never }
		| { tier: OpTier; routes?: never }
	);

/** A declared operation with its tier resolved. */
export interface Operation extends OperationFields {
	tier: OpTier;
	/** The server routes the operation calls, where it is known to call fixed ones. */
	routes?: readonly RouteTemplate[];
}
