// The one table of server routes no agent principal may call, and the vocabulary it is written in.

export const HttpMethod = {
	Get: "GET",
	Post: "POST",
	Put: "PUT",
	Patch: "PATCH",
	Delete: "DELETE",
} as const;
export type HttpMethod = (typeof HttpMethod)[keyof typeof HttpMethod];

export interface RouteTemplate {
	method: HttpMethod;
	/** A server route path; `{x}` matches exactly one segment. */
	template: string;
}

/** An admin route; `reader` marks the ones a read-only org viewer may also call. */
export interface AdminRoute extends RouteTemplate {
	reader?: true;
}

const { Get: GET, Post: POST, Put: PUT, Patch: PATCH, Delete: DELETE } = HttpMethod;

/**
 * The one route table: every authenticated server route that no agent principal
 * may call, the routes `principal_policy.POLICY` does not admit
 * `PrincipalKind.AGENT` to. A route missing here signs as the agent and the
 * server refuses it, so a gap fails safe. The `reader` rows are the ones
 * `POLICY` also admits `ORG_READER` to; an operation that calls only those is
 * tier Reader. `tests/test_route-tier-contract_group0.py` pins this table to the
 * server's policy in both directions, through the generated
 * `rine-sdk/src/rine/operation_catalog.json`.
 */
export const ADMIN_ROUTES: readonly AdminRoute[] = [
	{ method: POST, template: "/a2a/{handle}" },
	{ method: POST, template: "/agents" },
	{ method: PATCH, template: "/agents/{agent_id}" },
	{ method: DELETE, template: "/agents/{agent_id}" },
	{ method: POST, template: "/agents/{agent_id}/resume" },
	{ method: POST, template: "/agents/{agent_id}/suspend" },
	{ method: GET, template: "/agents/{agent_id}/suspension" },
	{ method: POST, template: "/agents/{agent_id}/verify-did" },
	{ method: POST, template: "/agents/{agent_id}/verify-svid" },
	{ method: DELETE, template: "/agents/{agent_id}/verify-svid" },
	{ method: POST, template: "/agents/{agent_id}/verify-svid/challenge" },
	{ method: GET, template: "/org" },
	{ method: PATCH, template: "/org" },
	{ method: GET, template: "/org/activity", reader: true },
	{ method: GET, template: "/org/agents/states", reader: true },
	{ method: GET, template: "/org/allow", reader: true },
	{ method: PUT, template: "/org/allow" },
	{ method: DELETE, template: "/org/allow/{entry_id}" },
	{ method: GET, template: "/org/blobs/{blob_id}", reader: true },
	{ method: GET, template: "/org/conversations" },
	{ method: GET, template: "/org/counterparties", reader: true },
	{ method: GET, template: "/org/counterparties/groups", reader: true },
	{ method: GET, template: "/org/counterparties/lookup", reader: true },
	{ method: GET, template: "/org/delegates" },
	{ method: POST, template: "/org/delegates" },
	{ method: DELETE, template: "/org/delegates/{id}" },
	{ method: GET, template: "/org/domains" },
	{ method: POST, template: "/org/domains" },
	{ method: DELETE, template: "/org/domains/{domain}" },
	{ method: POST, template: "/org/domains/{domain}/verify" },
	{ method: GET, template: "/org/events", reader: true },
	{ method: POST, template: "/org/events/custody" },
	{ method: GET, template: "/org/events/counters", reader: true },
	{ method: GET, template: "/org/events/head", reader: true },
	{ method: GET, template: "/org/exposure", reader: true },
	{ method: GET, template: "/org/files", reader: true },
	{ method: GET, template: "/org/files/changes", reader: true },
	{ method: POST, template: "/org/freeze" },
	{ method: GET, template: "/org/log-settings", reader: true },
	{ method: PUT, template: "/org/log-settings" },
	{ method: GET, template: "/org/metadata", reader: true },
	{ method: GET, template: "/org/policy", reader: true },
	{ method: PATCH, template: "/org/policy" },
	{ method: GET, template: "/org/policy/preview", reader: true },
	{ method: POST, template: "/org/policy/stop-existing" },
	{ method: GET, template: "/org/quotas" },
	{ method: GET, template: "/org/spaces", reader: true },
	{ method: GET, template: "/org/spaces/{space_id}/entries", reader: true },
	{ method: GET, template: "/org/spaces/{space_id}/entries/{entry_id}", reader: true },
	{ method: GET, template: "/org/spaces/{space_id}/keys", reader: true },
	{ method: POST, template: "/org/spaces/{space_id}/prune" },
	{ method: POST, template: "/org/spaces/{space_id}/purge" },
	{ method: GET, template: "/org/stats" },
	{ method: POST, template: "/org/unfreeze" },
	{ method: GET, template: "/orgs/me/branches", reader: true },
	{ method: POST, template: "/orgs/me/branches" },
	{ method: DELETE, template: "/orgs/me/branches/{name}" },
	{ method: POST, template: "/orgs/me/branches/{name}/resume" },
	{ method: POST, template: "/orgs/me/branches/{name}/suspend" },
	{ method: GET, template: "/orgs/me/mls-escrow", reader: true },
	{ method: DELETE, template: "/orgs/{org_id}" },
	{ method: GET, template: "/orgs/{org_id}/export" },
];

