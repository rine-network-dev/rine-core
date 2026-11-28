import { afterEach, describe, expect, it, vi } from "vitest";
import { orgRosterClient, orgRosterTier } from "../src/acting-roster.js";
import { HttpClient } from "../src/http.js";
import { Tier } from "../src/route-tier.js";

/** The tier each request of a client signs as. */
function tiersOf(): { client: HttpClient; tiers: Tier[] } {
	const tiers: Tier[] = [];
	const client = new HttpClient({
		apiUrl: "https://api.test",
		tokenFn: async (_force, scope) => {
			tiers.push(scope.tier);
			return "tok";
		},
	});
	return { client, tiers };
}

afterEach(() => vi.unstubAllGlobals());

describe("the agent list of an org", () => {
	it("test_org_roster_tier_when_an_admin_credential_is_held_then_it_is_the_admin_tier", () => {
		expect(orgRosterTier(false)).toBe(Tier.Admin);
	});

	it("test_org_roster_tier_when_agent_only_then_the_route_keeps_its_own_tier", () => {
		expect(orgRosterTier(true)).toBeUndefined();
	});

	it.each([
		[false, Tier.Admin],
		[true, Tier.Agent],
	])("test_org_roster_client_when_agent_only_is_%s_then_the_list_signs_as_%s", async (agentOnly, tier) => {
		vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
		const { client, tiers } = tiersOf();

		await orgRosterClient(client, agentOnly).get("/agents");

		expect(tiers).toEqual([tier]);
	});
});
