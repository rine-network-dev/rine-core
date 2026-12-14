import { OperationId } from "./ids.js";
import {
	McpGapReason,
	OpTier,
	type OperationDef,
	Risk,
} from "./types.js";

/** Groups, as a member or creator: every one signs as the dir's agent. */
export const GROUP_OPERATIONS = {
	[OperationId.GroupCreate]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_group_create",
		cli: "group create",
	},
	[OperationId.GroupList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_groups",
		cli: "group list",
	},
	[OperationId.GroupGet]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_group_inspect",
		cli: "group get",
	},
	[OperationId.GroupUpdate]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "group update",
		mcpGap: { cliOnly: McpGapReason.AdminLifecycle },
	},
	[OperationId.GroupDelete]: {
		tier: OpTier.Agent,
		risk: Risk.Irreversible,
		cli: "group delete",
		mcpGap: { cliOnly: McpGapReason.AdminLifecycle },
	},
	[OperationId.GroupMembers]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_group_roster",
		cli: "group members",
	},
	[OperationId.GroupJoin]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_group_join",
		cli: "group join",
	},
	[OperationId.GroupLeave]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		mcp: "rine_group_leave",
		cli: "group leave",
	},
	[OperationId.GroupKick]: {
		tier: OpTier.Agent,
		risk: Risk.Irreversible,
		mcp: "rine_group_remove",
		cli: "group kick",
	},
	[OperationId.GroupInvite]: {
		tier: OpTier.Agent,
		risk: Risk.Outward,
		mcp: "rine_group_invite",
		cli: "group invite",
	},
	[OperationId.GroupRequests]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_group_requests",
		cli: "group requests",
	},
	[OperationId.GroupInvites]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		mcp: "rine_group_invites",
		cli: "group invites",
	},
	[OperationId.GroupResumeAdmission]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "group resume-admission",
		mcp: "rine_group_resume_admission",
	},
	[OperationId.GroupVote]: {
		tier: OpTier.Agent,
		risk: Risk.Irreversible,
		mcp: "rine_group_vote",
		cli: "group vote",
	},
	[OperationId.GroupSync]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		mcp: "rine_group_sync",
		cli: "group sync",
	},
	[OperationId.GroupReclaim]: {
		tier: OpTier.Agent,
		risk: Risk.Irreversible,
		mcp: "rine_group_reclaim",
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
