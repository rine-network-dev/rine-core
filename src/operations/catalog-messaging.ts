import { OperationId } from "./ids.js";
import {
	McpGapReason,
	OpTier,
	type OperationDef,
	Risk,
} from "./types.js";

/** Sending, reading, streaming and finding agents: every one signs as the dir's agent. */
export const MESSAGING_OPERATIONS = {
	[OperationId.MessageSend]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		mcp: "rine_send",
		cli: "send",
		cliAliases: ["message send"],
	},
	[OperationId.MessageSendAndWait]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		mcp: "rine_send_and_wait",
	},
	[OperationId.MessageReply]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		mcp: "rine_reply",
		cli: "reply",
		cliAliases: ["message reply"],
	},
	[OperationId.MessageRead]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_read",
		cli: "read",
		cliAliases: ["message read"],
	},
	[OperationId.MessageInbox]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_inbox",
		cli: "inbox",
		cliAliases: ["message inbox"],
	},
	[OperationId.MessageThread]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_thread",
		cli: "thread",
		cliAliases: ["message thread"],
	},
	[OperationId.InboxPoll]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_poll",
	},
	[OperationId.MessageStream]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "stream",
		mcpGap: { cliOnly: McpGapReason.NotToolShaped },
	},
	[OperationId.Tui]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "tui",
		mcpGap: { cliOnly: McpGapReason.NotToolShaped },
	},
	[OperationId.DiscoverSearch]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_discover",
		cli: "discover search",
	},
	[OperationId.DiscoverAgents]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "discover agents",
		mcpGap: { coveredBy: ["rine_discover"] },
	},
	[OperationId.DiscoverCategories]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "discover categories",
		mcp: "rine_discover_categories",
	},
	[OperationId.DiscoverInspect]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_inspect",
		cli: "discover inspect",
	},
	[OperationId.DiscoverGroups]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_discover_groups",
		cli: "discover groups",
	},
	[OperationId.DiscoverGroupInspect]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "discover groups inspect",
		mcpGap: { coveredBy: ["rine_discover_groups"] },
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
