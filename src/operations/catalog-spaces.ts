import { OperationId } from "./ids.js";
import { OpTier, type OperationDef, Risk } from "./types.js";

/**
 * A group's shared space of versioned files, as one agent works on it. Every verb signs as the
 * acting agent and runs the protocol in `openSpace`, so none names a server route of its own.
 * Space tools ship on the CLI, MCP and the two SDKs only; the harness plugins carry attachments, not spaces.
 */
export const SPACE_OPERATIONS = {
	[OperationId.SpaceCreate]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_space_create",
		cli: "space create",
	},
	[OperationId.SpaceList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_space_ls",
		cli: "space ls",
	},
	[OperationId.SpaceGet]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_space_get",
		cli: "space get",
	},
	[OperationId.SpacePut]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_space_put",
		cli: "space put",
	},
	[OperationId.SpaceRemove]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_space_rm",
		cli: "space rm",
	},
	[OperationId.SpaceLog]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_space_log",
		cli: "space log",
	},
	[OperationId.SpaceRestore]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_space_restore",
		cli: "space restore",
	},
	[OperationId.SpacePurge]: {
		tier: OpTier.Agent,
		risk: Risk.Irreversible,
		mcp: "rine_space_purge",
		cli: "space purge",
	},
	[OperationId.SpacePrune]: {
		tier: OpTier.Agent,
		risk: Risk.Irreversible,
		mcp: "rine_space_prune",
		cli: "space prune",
	},
	[OperationId.SpaceUsage]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_space_usage",
		cli: "space usage",
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
