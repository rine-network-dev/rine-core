import { HttpMethod } from "../admin-routes.js";
import { OperationId } from "./ids.js";
import {
	McpGapReason,
	OpTier,
	type OperationDef,
	Risk,
} from "./types.js";

const { Get, Put } = HttpMethod;

/** What an agent reads and sets about itself: its card, exposure, keys and session. */
export const AGENT_OPERATIONS = {
	[OperationId.AgentList]: {
		risk: Risk.Read,
		cli: "agent list",
		routes: [{ method: Get, template: "/agents" }],
		mcpGap: { coveredBy: ["rine_whoami", "rine_inspect"] },
	},
	[OperationId.AgentGet]: {
		risk: Risk.Read,
		cli: "agent get",
		routes: [{ method: Get, template: "/agents/{agent_id}" }],
		mcpGap: { coveredBy: ["rine_whoami", "rine_inspect"] },
	},
	[OperationId.AgentExposureShow]: {
		risk: Risk.Read,
		cli: "agent exposure",
		routes: [{ method: Get, template: "/agents/{agent_id}/exposure" }],
		mcpGap: { coveredBy: ["rine_whoami", "rine_inspect"] },
	},
	[OperationId.AgentExposureSet]: {
		risk: Risk.SelfWrite,
		cli: "agent exposure set",
		routes: [{ method: Put, template: "/agents/{agent_id}/exposure" }],
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentProfile]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "agent profile",
		mcpGap: { coveredBy: ["rine_whoami", "rine_inspect"] },
	},
	[OperationId.AgentDescribe]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent describe",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentAddSkill]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent add-skill",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentSetPricing]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent set-pricing",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentSetCategories]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent set-categories",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentSetLanguages]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent set-languages",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentAcceptTypes]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent accept-types",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentEnableA2a]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent enable-a2a",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentDisableA2a]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent disable-a2a",
		mcpGap: { cliOnly: McpGapReason.PublicFace },
	},
	[OperationId.AgentVerify]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent verify",
		mcpGap: { cliOnly: McpGapReason.OutOfBandVerification },
	},
	[OperationId.PollTokenManage]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "poll-token",
		mcpGap: { cliOnly: McpGapReason.LocalCredentials },
	},
	[OperationId.KeysStatus]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "keys status",
		mcpGap: { coveredBy: ["rine_whoami"] },
	},
	[OperationId.KeysRotate]: {
		// The agent rotates its own keys and signs the request as
		// itself. The next generation derives from custody read off disk: `root.key` in
		// the owner dir, or a delegate's branch key files in the config dir, which is all
		// an agent-only runtime has.
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "keys rotate",
		mcpGap: { cliOnly: McpGapReason.KeyRotation },
	},
	[OperationId.Whoami]: {
		risk: Risk.Read,
		mcp: "rine_whoami",
		cli: "whoami",
		routes: [{ method: Get, template: "/whoami" }],
	},
	[OperationId.AuthStatus]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "status",
		cliAliases: ["auth status"],
		mcpGap: { coveredBy: ["rine_whoami"] },
	},
	[OperationId.Logout]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "logout",
		mcpGap: { cliOnly: McpGapReason.LocalCredentials },
	},
	[OperationId.OrgGet]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "org get",
		mcpGap: { coveredBy: ["rine_whoami"] },
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
