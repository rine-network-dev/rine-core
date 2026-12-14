import { OperationId } from "./ids.js";
import {
	McpGapReason,
	OpTier,
	type OperationDef,
	Risk,
} from "./types.js";

/** Webhooks, funnel hooks and the relay: an agent manages only its own. */
export const HOOK_OPERATIONS = {
	[OperationId.WebhookCreate]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		cli: "webhook create",
		mcpGap: { cliOnly: McpGapReason.HostSetup },
	},
	[OperationId.WebhookList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "webhook list",
		mcpGap: { cliOnly: McpGapReason.HostSetup },
	},
	[OperationId.WebhookDelete]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "webhook delete",
		mcpGap: { cliOnly: McpGapReason.HostSetup },
	},
	[OperationId.WebhookDeactivate]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "webhook deactivate",
		mcpGap: { cliOnly: McpGapReason.HostSetup },
	},
	[OperationId.WebhookActivate]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "webhook activate",
		mcpGap: { cliOnly: McpGapReason.HostSetup },
	},
	[OperationId.WebhookDeliveries]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "webhook deliveries",
		mcpGap: { cliOnly: McpGapReason.HostSetup },
	},
	[OperationId.HookCreate]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_hook_create",
		cli: "hook create",
	},
	[OperationId.HookList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_hook_list",
		cli: "hook list",
	},
	[OperationId.HookDelete]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		mcp: "rine_hook_delete",
		cli: "hook delete",
	},
	[OperationId.Relay]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		cli: "relay",
		mcpGap: { cliOnly: McpGapReason.NotToolShaped },
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
