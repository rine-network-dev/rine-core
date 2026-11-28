import { HttpMethod } from "../admin-routes.js";
import { OperationId } from "./ids.js";
import { OpTier, type OperationDef, Risk } from "./types.js";

const { Get, Post, Patch, Delete } = HttpMethod;

/**
 * Agent lifecycle and org-level calls that only the org or a branch may make. The ones
 * with an `sdkAdmin` entry live under `client.admin` in the SDKs.
 */
export const ADMIN_OPERATIONS = {
	[OperationId.AgentCreate]: {
		sdkAdmin: { ts: "createAgent", py: "create_agent" },
		risk: Risk.SelfWrite,
		mcp: "rine_agent_create",
		cli: "agent create",
		routes: [{ method: Post, template: "/agents" }],
	},
	[OperationId.AgentUpdate]: {
		sdkAdmin: { ts: "updateAgent", py: "update_agent" },
		risk: Risk.SelfWrite,
		cli: "agent update",
		routes: [{ method: Patch, template: "/agents/{agent_id}" }],
	},
	[OperationId.AgentRevoke]: {
		sdkAdmin: { ts: "revokeAgent", py: "revoke_agent" },
		risk: Risk.Irreversible,
		cli: "agent revoke",
		routes: [{ method: Delete, template: "/agents/{agent_id}" }],
	},
	[OperationId.AgentSuspend]: {
		risk: Risk.SelfWrite,
		cli: "agent suspend",
		routes: [{ method: Post, template: "/agents/{agent_id}/suspend" }],
	},
	[OperationId.AgentResume]: {
		risk: Risk.SelfWrite,
		cli: "agent resume",
		routes: [{ method: Post, template: "/agents/{agent_id}/resume" }],
	},
	[OperationId.AgentSuspension]: {
		risk: Risk.Read,
		cli: "agent suspension",
		routes: [{ method: Get, template: "/agents/{agent_id}/suspension" }],
	},
	[OperationId.VerifyIdentity]: {
		sdkAdmin: { ts: "verifyIdentity", py: "verify_identity" },
		risk: Risk.SelfWrite,
		mcp: "rine_verify_identity",
		cli: "verify-identity",
		routes: [
			{ method: Post, template: "/agents/{agent_id}/verify-svid/challenge" },
			{ method: Post, template: "/agents/{agent_id}/verify-svid" },
		],
	},
	[OperationId.OrgUpdate]: {
		sdkAdmin: { ts: "updateOrg", py: "update_org" },
		risk: Risk.SelfWrite,
		cli: "org update",
		routes: [{ method: Patch, template: "/org" }],
	},
	[OperationId.OrgQuotas]: {
		sdkAdmin: { ts: "getQuotas", py: "get_quotas" },
		risk: Risk.Read,
		routes: [{ method: Get, template: "/org/quotas" }],
	},
	[OperationId.OrgErase]: {
		sdkAdmin: { ts: "eraseOrg", py: "erase_org" },
		risk: Risk.Irreversible,
		routes: [{ method: Delete, template: "/orgs/{org_id}" }],
	},
	[OperationId.OrgExport]: {
		sdkAdmin: { ts: "exportOrg", py: "export_org" },
		risk: Risk.Read,
		routes: [{ method: Get, template: "/orgs/{org_id}/export" }],
	},
	[OperationId.OrgRecover]: {
		tier: OpTier.Admin,
		risk: Risk.SelfWrite,
		cli: "org recover",
	},
	[OperationId.OrgPhrase]: {
		tier: OpTier.Admin,
		risk: Risk.Outward,
		cli: "org phrase",
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
