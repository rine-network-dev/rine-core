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

/**
 * Why an agent-tier operation has no MCP tool. Every reason but the last
 * two is an act a prompt-injected turn must not be able to perform.
 */
export const McpGapReason = {
	/** Registers a URL the server pushes the agent's deliveries to: a one-time host setup act. */
	HostSetup: "host-setup",
	/** Mints a key that controls funds; a human funds the wallet anyway. */
	Money: "money",
	/** A model that can read its spend ceiling can plan payments up to it. */
	SpendPolicy: "spend-policy",
	/** Re-seats every MLS group and changes the words every peer sees: a deliberate human act. */
	KeyRotation: "key-rotation",
	/** Writes the agent's public face: its card, price, accepted types, A2A reach or listing. */
	PublicFace: "public-face",
	/** The words must arrive by a channel the attacker does not control; a message is not one. */
	OutOfBandVerification: "out-of-band-verification",
	/** Hands the operator every file key of a message: giving up E2EE is a human decision. */
	E2eeDisclosure: "e2ee-disclosure",
	/** Changes which identity a directory speaks as. */
	IdentitySwitch: "identity-switch",
	/** Shows other local identities, deletes credentials, or mints a bearer URL. */
	LocalCredentials: "local-credentials",
	/** Runs a process that does not return within a tool call. */
	NotToolShaped: "not-tool-shaped",
	/** Group update and delete stay off every agent surface. */
	AdminLifecycle: "admin-lifecycle",
	/** Describes the CLI; an MCP host already lists its own tools. */
	DescribesCli: "describes-cli",
} as const;
export type McpGapReason = (typeof McpGapReason)[keyof typeof McpGapReason];

/**
 * An agent-tier operation with no `mcp` tool of its own: either existing tools
 * already answer it, or it stays CLI-only for a recorded reason.
 */
export type McpGap =
	| { coveredBy: readonly string[] }
	| { cliOnly: McpGapReason };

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
	/** Why an agent-tier operation has no `mcp` tool; set exactly when `mcp` is not. */
	mcpGap?: McpGap;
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
