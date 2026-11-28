// Which tier signs a request: the dir's agent, or the org/branch admin principal.
import { ACTING_AGENT_HEADER } from "./actor.js";
import { type AdminRoute, ADMIN_ROUTES, HttpMethod, type RouteTemplate } from "./admin-routes.js";
import { OpTier } from "./operations/types.js";

/**
 * The two principals a config dir can sign a request as: the {@link OpTier}s a
 * request can sign at (a reader is an operation's tier, never a signing one).
 */
export const Tier = {
	/** The dir's own agent: least privilege, never reads the org root. */
	Agent: OpTier.Agent,
	/** The org or branch principal (`resolveAuth`, owner-first): loads the root. */
	Admin: OpTier.Admin,
} as const;
export type Tier = (typeof Tier)[keyof typeof Tier];

/**
 * What one request is signed for: its tier, the agent its `X-Rine-Agent` header
 * names, and the agent its `/agents/{id}/...` path names.
 *
 * `pathAgent` acts like `actor` when the config dir holds that agent's keys: an
 * SDK-internal call for a sibling agent (its welcomes, its KeyPackages) names it
 * only in the path.
 */
export interface TokenScope {
	tier: Tier;
	actor: string | undefined;
	pathAgent?: string | undefined;
}

const PARAM = /^\{[^/{}]+\}$/;

function segments(path: string): string[] {
	return path.split("/");
}

function matches(template: string[], path: string[]): boolean {
	if (template.length !== path.length) return false;
	return template.every(
		(part, i) => part === path[i] || (PARAM.test(part) && path[i] !== ""),
	);
}

const ADMIN_SEGMENTS = ADMIN_ROUTES.map((route) => ({
	route,
	parts: segments(route.template),
}));

function pathSegments(path: string): string[] {
	return segments(path.split(/[?#]/, 1)[0] as string);
}

/**
 * The `{id}` of an `/agents/{id}/...` path, except for a key lookup
 * (`GET /agents/{id}/keys`, a public read of published keys), which acts as nobody.
 */
function pathAgentOf(method: string, parts: string[]): string | undefined {
	const id = parts[2];
	if (parts.length <= 2 || parts[1] !== "agents" || id === undefined || id === "") return undefined;
	const keyLookup = method.toUpperCase() === HttpMethod.Get && parts.length === 4 && parts[3] === "keys";
	return keyLookup ? undefined : id;
}

function adminRouteOf(method: string, path: string): AdminRoute | undefined {
	const verb = method.toUpperCase();
	const parts = pathSegments(path);
	return ADMIN_SEGMENTS.find((row) => row.route.method === verb && matches(row.parts, parts))?.route;
}

/**
 * The tier `(method, path)` signs as: Admin when it matches an
 * {@link ADMIN_ROUTES} template (the query is ignored), Agent otherwise.
 */
export function routeTier(method: string, path: string): Tier {
	return adminRouteOf(method, path) === undefined ? Tier.Agent : Tier.Admin;
}

/**
 * The tier an operation that calls `routes` needs: Agent when none is an admin
 * route, Reader when every one is a reader route, else Admin. A mix of agent and
 * admin routes has no single principal and throws, so a typo cannot quietly
 * downgrade an operation.
 */
export function tierOfRoutes(routes: readonly RouteTemplate[]): OpTier {
	const rows = routes.map((r) => adminRouteOf(r.method, r.template));
	if (rows.every((row) => row === undefined)) return OpTier.Agent;
	if (rows.includes(undefined)) {
		throw new Error(`routes mix agent and admin routes: ${JSON.stringify(routes)}`);
	}
	return rows.every((row) => row?.reader === true) ? OpTier.Reader : OpTier.Admin;
}

/** The value of `X-Rine-Agent` in `headers`, matched case-insensitively. */
function actorHeader(headers: Record<string, string>): string | undefined {
	const want = ACTING_AGENT_HEADER.toLowerCase();
	let found: string | undefined;
	for (const [name, value] of Object.entries(headers)) {
		if (name.toLowerCase() === want) found = value;
	}
	return found;
}

/**
 * The scope one request is signed for: Admin when `forced` says so or the route
 * is an admin route, else Agent; the actor is the merged `X-Rine-Agent` header and
 * `pathAgent` the agent an `/agents/{id}/...` path names.
 */
export function requestScope(
	method: string,
	path: string,
	headers: Record<string, string>,
	forced?: Tier,
): TokenScope {
	return {
		tier: forced ?? routeTier(method, path),
		actor: actorHeader(headers),
		pathAgent: pathAgentOf(method, pathSegments(path)),
	};
}
