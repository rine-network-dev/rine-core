import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADMIN_ROUTES, HttpMethod } from "../src/admin-routes.js";
import { OpTier } from "../src/operations/types.js";
import { Tier, requestScope, routeTier, tierOfRoutes } from "../src/route-tier.js";

const ID = "11111111-1111-4111-8111-111111111111";

describe("routeTier", () => {
	it.each([
		["POST", "/agents"],
		["PATCH", `/agents/${ID}`],
		["DELETE", `/agents/${ID}`],
		["GET", `/agents/${ID}/suspension`],
		["DELETE", `/orgs/${ID}`],
		["GET", `/orgs/${ID}/export`],
		["POST", "/orgs/me/branches/main/suspend"],
		["GET", "/org/events?after=5"],
		["get", "/org"],
	])("test_routeTier_when_%s_%s_then_admin", (method, path) => {
		expect(routeTier(method, path)).toBe(Tier.Admin);
	});

	it.each([
		["GET", "/agents"],
		["GET", `/agents/${ID}`],
		["GET", `/agents/${ID}/messages`],
		["POST", `/agents/${ID}/messages/mark-delivered`],
		["GET", "/orgs/me/branches/main/escrow-key"],
		["POST", "/messages"],
		["GET", "/whoami"],
		["GET", "/org/files/usage"],
		["POST", "/org"],
		["GET", "/org/"],
		["DELETE", "/agents/"],
		["GET", "/a-route-that-does-not-exist"],
	])("test_routeTier_when_%s_%s_then_agent", (method, path) => {
		expect(routeTier(method, path)).toBe(Tier.Agent);
	});

	it("test_admin_routes_when_listed_then_each_template_is_unique_and_matches_itself", () => {
		const keys = ADMIN_ROUTES.map((r) => `${r.method} ${r.template}`);
		expect(new Set(keys).size).toBe(keys.length);
		for (const route of ADMIN_ROUTES) {
			expect(routeTier(route.method, route.template.replaceAll(/\{[^}]+\}/g, ID))).toBe(
				Tier.Admin,
			);
		}
	});
});

describe("tierOfRoutes", () => {
	const { Get, Patch } = HttpMethod;

	it("test_tierOfRoutes_when_no_route_is_an_admin_route_then_agent", () => {
		expect(tierOfRoutes([{ method: Get, template: "/agents/{agent_id}" }])).toBe(OpTier.Agent);
	});

	it("test_tierOfRoutes_when_every_route_is_a_reader_route_then_reader", () => {
		expect(tierOfRoutes([{ method: Get, template: "/org/policy" }])).toBe(OpTier.Reader);
	});

	it("test_tierOfRoutes_when_an_admin_route_is_not_a_reader_route_then_admin", () => {
		expect(
			tierOfRoutes([
				{ method: Get, template: "/org/policy" },
				{ method: Patch, template: "/org/policy" },
			]),
		).toBe(OpTier.Admin);
	});

	it("test_tierOfRoutes_when_agent_and_admin_routes_mix_then_throws", () => {
		expect(() =>
			tierOfRoutes([
				{ method: Get, template: "/agents/{agent_id}" },
				{ method: Get, template: "/org/policy" },
			]),
		).toThrow(/mix agent and admin routes/);
	});

	it("test_tierOfRoutes_when_a_route_is_named_with_other_param_names_then_it_still_matches", () => {
		expect(tierOfRoutes([{ method: Patch, template: "/agents/{id}" }])).toBe(OpTier.Admin);
	});
});

describe("requestScope", () => {
	it("test_requestScope_when_forced_admin_then_an_agent_route_is_admin", () => {
		expect(requestScope("GET", "/groups", {}, Tier.Admin)).toEqual({
			tier: Tier.Admin,
			actor: undefined,
		});
	});

	it("test_requestScope_when_the_actor_header_is_any_case_then_it_is_the_actor", () => {
		expect(requestScope("GET", "/groups", { "x-rine-agent": ID })).toEqual({
			tier: Tier.Agent,
			actor: ID,
		});
	});
});

interface ScopeVector {
	name: string;
	method: string;
	path: string;
	headers: Record<string, string>;
	tier: string;
	actor: string | null;
	pathAgent: string | null;
}

const VECTORS: { vectors: ScopeVector[] } = JSON.parse(
	readFileSync(new URL("./fixtures/route-scope-vectors.json", import.meta.url), "utf8"),
);

describe("requestScope shared vectors", () => {
	it.each(VECTORS.vectors)("test_requestScope_when_$name_then_it_matches_the_python_twin", (v) => {
		const scope = requestScope(v.method, v.path, v.headers);

		expect(scope.tier).toBe(v.tier);
		expect(scope.actor ?? null).toBe(v.actor);
		expect(scope.pathAgent ?? null).toBe(v.pathAgent);
	});
});
