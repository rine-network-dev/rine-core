import { OperationId } from "./ids.js";
import {
	McpGapReason,
	OpTier,
	type OperationDef,
	Risk,
} from "./types.js";

/**
 * Local operations on the config dir. The ones that read or write root material
 * are Admin even though they call no admin route.
 */
export const LOCAL_OPERATIONS = {
	[OperationId.CatalogList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "catalog",
		mcpGap: { cliOnly: McpGapReason.DescribesCli },
	},
	[OperationId.IdentityShow]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "identity show",
		mcpGap: { coveredBy: ["rine_whoami"] },
	},
	[OperationId.IdentityList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "identity list",
		mcpGap: { cliOnly: McpGapReason.LocalCredentials },
	},
	[OperationId.IdentityBind]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "identity bind",
		mcpGap: { cliOnly: McpGapReason.IdentitySwitch },
	},
	[OperationId.IdentityUnbind]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "identity unbind",
		mcpGap: { cliOnly: McpGapReason.IdentitySwitch },
	},
	[OperationId.IdentityAdopt]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "identity adopt",
		mcpGap: { cliOnly: McpGapReason.IdentitySwitch },
	},
	[OperationId.Register]: {
		tier: OpTier.Admin,
		risk: Risk.SelfWrite,
		cli: "register",
	},
	[OperationId.Onboard]: {
		tier: OpTier.Admin,
		risk: Risk.SelfWrite,
		mcp: "rine_onboard",
		cli: "onboard",
	},
	[OperationId.FleetConnect]: {
		tier: OpTier.Admin,
		risk: Risk.Outward,
		mcp: "rine_fleet_connect",
		cli: "fleet connect",
	},
	[OperationId.IdentityNew]: {
		tier: OpTier.Admin,
		risk: Risk.SelfWrite,
		cli: "identity new",
	},
	[OperationId.KeysExport]: {
		tier: OpTier.Admin,
		risk: Risk.Outward,
		cli: "keys export",
	},
	[OperationId.KeysImport]: {
		tier: OpTier.Admin,
		risk: Risk.SelfWrite,
		cli: "keys import",
	},
	[OperationId.AuthToken]: {
		tier: OpTier.Admin,
		risk: Risk.Outward,
		cli: "auth token",
	},
	[OperationId.PluginStatus]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "plugin status",
		mcpGap: { cliOnly: McpGapReason.NotToolShaped },
	},
	[OperationId.PluginMute]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "plugin mute",
		mcpGap: { cliOnly: McpGapReason.NotToolShaped },
	},
	[OperationId.PluginUnmute]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "plugin unmute",
		mcpGap: { cliOnly: McpGapReason.NotToolShaped },
	},
	[OperationId.PluginPostConsent]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "plugin post-consent",
		mcpGap: { cliOnly: McpGapReason.NotToolShaped },
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
