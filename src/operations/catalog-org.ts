import { HttpMethod } from "../admin-routes.js";
import { OperationId } from "./ids.js";
import { OpTier, type OperationDef, Risk } from "./types.js";

const { Get, Post, Put, Patch, Delete } = HttpMethod;

/** What an org's governance commands change. A command that only reads reader routes is tier Reader. */
export const ORG_OPERATIONS = {
	[OperationId.OrgFreeze]: {
		risk: Risk.SelfWrite,
		cli: "org freeze",
		routes: [{ method: Post, template: "/org/freeze" }],
	},
	[OperationId.OrgUnfreeze]: {
		risk: Risk.SelfWrite,
		cli: "org unfreeze",
		routes: [{ method: Post, template: "/org/unfreeze" }],
	},
	[OperationId.OrgRulesShow]: {
		risk: Risk.Read,
		cli: "org rules show",
		routes: [{ method: Get, template: "/org/policy" }],
	},
	[OperationId.OrgRulesSet]: {
		risk: Risk.SelfWrite,
		cli: "org rules set",
		routes: [{ method: Patch, template: "/org/policy" }],
	},
	[OperationId.OrgRulesPreview]: {
		risk: Risk.Read,
		cli: "org rules preview",
		routes: [{ method: Get, template: "/org/policy/preview" }],
	},
	[OperationId.OrgRulesStopExisting]: {
		risk: Risk.Irreversible,
		cli: "org rules stop-existing",
		routes: [{ method: Post, template: "/org/policy/stop-existing" }],
	},
	[OperationId.OrgDelegateCreate]: {
		risk: Risk.Outward,
		cli: "org delegate create",
		routes: [{ method: Post, template: "/org/delegates" }],
	},
	[OperationId.OrgDelegateList]: {
		risk: Risk.Read,
		cli: "org delegate list",
		routes: [{ method: Get, template: "/org/delegates" }],
	},
	[OperationId.OrgDelegateRevoke]: {
		risk: Risk.SelfWrite,
		cli: "org delegate revoke",
		routes: [{ method: Delete, template: "/org/delegates/{id}" }],
	},
	[OperationId.OrgDelegateKeygen]: {
		tier: OpTier.Admin,
		risk: Risk.SelfWrite,
		cli: "org delegate keygen",
	},
	[OperationId.OrgDelegateAdopt]: {
		tier: OpTier.Admin,
		risk: Risk.SelfWrite,
		cli: "org delegate adopt",
	},
	[OperationId.OrgEventsTail]: {
		risk: Risk.Read,
		cli: "org events tail",
		routes: [
			{ method: Get, template: "/org/events" },
			{ method: Get, template: "/org/events/head" },
		],
	},
	[OperationId.OrgMetadataTail]: {
		risk: Risk.Read,
		cli: "org metadata tail",
		routes: [{ method: Get, template: "/org/metadata" }],
	},
	[OperationId.OrgCounterparties]: {
		risk: Risk.Read,
		cli: "org counterparties",
		routes: [{ method: Get, template: "/org/counterparties" }],
	},
	[OperationId.OrgCounterpartiesAllow]: {
		risk: Risk.SelfWrite,
		cli: "org counterparties allow",
		routes: [{ method: Put, template: "/org/allow" }],
	},
	[OperationId.OrgCounterpartiesBlock]: {
		risk: Risk.SelfWrite,
		cli: "org counterparties block",
		routes: [{ method: Put, template: "/org/allow" }],
	},
	[OperationId.OrgCounterpartiesRemove]: {
		risk: Risk.SelfWrite,
		cli: "org counterparties remove",
		routes: [{ method: Delete, template: "/org/allow/{entry_id}" }],
	},
	[OperationId.OrgCounterpartiesEntries]: {
		risk: Risk.Read,
		cli: "org counterparties entries",
		routes: [{ method: Get, template: "/org/allow" }],
	},
	[OperationId.OrgDomainAdd]: {
		risk: Risk.SelfWrite,
		cli: "org domain add",
		routes: [{ method: Post, template: "/org/domains" }],
	},
	[OperationId.OrgDomainVerify]: {
		risk: Risk.SelfWrite,
		cli: "org domain verify",
		routes: [{ method: Post, template: "/org/domains/{domain}/verify" }],
	},
	[OperationId.OrgDomainList]: {
		risk: Risk.Read,
		cli: "org domain list",
		routes: [{ method: Get, template: "/org/domains" }],
	},
	[OperationId.OrgDomainRemove]: {
		risk: Risk.SelfWrite,
		cli: "org domain remove",
		routes: [{ method: Delete, template: "/org/domains/{domain}" }],
	},
	[OperationId.OrgExposure]: {
		risk: Risk.Read,
		cli: "org exposure",
		routes: [{ method: Get, template: "/org/exposure" }],
	},
	[OperationId.OrgLogSettingsGet]: {
		risk: Risk.Read,
		cli: "org log-settings get",
		routes: [{ method: Get, template: "/org/log-settings" }],
	},
	[OperationId.OrgLogSettingsSet]: {
		risk: Risk.SelfWrite,
		cli: "org log-settings set",
		routes: [{ method: Put, template: "/org/log-settings" }],
	},
	[OperationId.OrgBranchCreate]: {
		risk: Risk.SelfWrite,
		cli: "org branch create",
		routes: [{ method: Post, template: "/orgs/me/branches" }],
	},
	[OperationId.OrgBranchSuspend]: {
		risk: Risk.SelfWrite,
		cli: "org branch suspend",
		routes: [{ method: Post, template: "/orgs/me/branches/{name}/suspend" }],
	},
	[OperationId.OrgBranchResume]: {
		risk: Risk.SelfWrite,
		cli: "org branch resume",
		routes: [{ method: Post, template: "/orgs/me/branches/{name}/resume" }],
	},
	[OperationId.OrgBranchRevoke]: {
		risk: Risk.Irreversible,
		cli: "org branch revoke",
		routes: [{ method: Delete, template: "/orgs/me/branches/{name}" }],
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
