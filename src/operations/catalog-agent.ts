import { HttpMethod } from "../admin-routes.js";
import { OperationId } from "./ids.js";
import { OpTier, type OperationDef, Risk } from "./types.js";

const { Get, Put } = HttpMethod;

/** What an agent reads and sets about itself: its card, exposure, keys and session. */
export const AGENT_OPERATIONS = {
	[OperationId.AgentList]: {
		risk: Risk.Read,
		cli: "agent list",
		routes: [{ method: Get, template: "/agents" }],
	},
	[OperationId.AgentGet]: {
		risk: Risk.Read,
		cli: "agent get",
		routes: [{ method: Get, template: "/agents/{agent_id}" }],
	},
	[OperationId.AgentExposureShow]: {
		risk: Risk.Read,
		cli: "agent exposure",
		routes: [{ method: Get, template: "/agents/{agent_id}/exposure" }],
	},
	[OperationId.AgentExposureSet]: {
		risk: Risk.SelfWrite,
		cli: "agent exposure set",
		routes: [{ method: Put, template: "/agents/{agent_id}/exposure" }],
	},
	[OperationId.AgentProfile]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "agent profile",
	},
	[OperationId.AgentDescribe]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent describe",
	},
	[OperationId.AgentAddSkill]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent add-skill",
	},
	[OperationId.AgentSetPricing]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent set-pricing",
	},
	[OperationId.AgentSetCategories]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent set-categories",
	},
	[OperationId.AgentSetLanguages]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent set-languages",
	},
	[OperationId.AgentAcceptTypes]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent accept-types",
	},
	[OperationId.AgentEnableA2a]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent enable-a2a",
	},
	[OperationId.AgentDisableA2a]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent disable-a2a",
	},
	[OperationId.AgentVerify]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "agent verify",
	},
	[OperationId.PollTokenManage]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "poll-token",
	},
	[OperationId.KeysStatus]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "keys status",
	},
	[OperationId.KeysRotate]: {
		// The agent rotates its own keys and signs the request as
		// itself. The next generation derives from custody read off disk: `root.key` in
		// the owner dir, or a delegate's branch key files in the config dir, which is all
		// an agent-only runtime has.
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "keys rotate",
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
	},
	[OperationId.Logout]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "logout",
	},
	[OperationId.OrgGet]: { tier: OpTier.Agent, risk: Risk.Read, cli: "org get" },
} satisfies Partial<Record<OperationId, OperationDef>>;
