import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRead } from "../src/api-types.js";
import { ADMIN_TIER_UNAVAILABLE, AdminTierUnavailableError, createTierTokenFn } from "../src/auth-tier.js";
import { HttpClient } from "../src/http.js";
import { writeIdentityFile } from "../src/identity-file.js";
import { resolveActor } from "../src/resolve-agent.js";
import {
	type CustodyFixture,
	FIXTURE_ORG_ID,
	makeCustodyFixture,
	seedAgentRuntime,
} from "../src/testing.js";

const API = "https://api.test";
const AGENT = "11111111-1111-4111-8111-111111111111";
const SIBLING = "22222222-2222-4222-8222-222222222222";

const agent = (id: string, name: string): AgentRead => ({
	id,
	name,
	handle: `${name}@acme.rine.network`,
	human_oversight: false,
	incoming_policy: "open",
	outgoing_policy: "open",
	created_at: "2026-01-01T00:00:00Z",
});
const SELF = agent(AGENT, "ops");
const OTHER = agent(SIBLING, "billing");

let fx: CustodyFixture;
/** Who listed `GET /agents`: the principal of each listing, in order. */
let listings: string[];

function fakeServer(url: string, init: RequestInit): Response {
	if (url === `${API}/oauth/token`) {
		const jws = new URLSearchParams(init.body as string).get("client_assertion") as string;
		const sub = JSON.parse(Buffer.from(jws.split(".")[1] as string, "base64url").toString()).sub;
		return Response.json({ access_token: sub, expires_in: 900 });
	}
	const principal = ((init.headers as Record<string, string>).Authorization as string).slice(7);
	listings.push(principal);
	// Under an agent principal the server lists that agent alone.
	const items = principal.startsWith("agent:") ? [SELF] : [SELF, OTHER];
	return Response.json({ items });
}

function tierClient(agentOnly = false): HttpClient {
	const dirs = agentOnly ? { configDir: fx.dirs.configDir, agentOnly: true as const } : fx.dirs;
	return new HttpClient({ ...createTierTokenFn(dirs, API), apiUrl: API });
}

beforeEach(() => {
	fx = makeCustodyFixture();
	seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
	writeIdentityFile(fx.dirs.configDir, {
		home: fx.dirs.configDir,
		handle: SELF.handle as string,
		created_at: "2026-11-20T00:00:00Z",
	});
	listings = [];
	vi.stubEnv("RINE_TOKEN", "");
	vi.stubEnv("RINE_AGENT", "");
	delete process.env.RINE_AGENT;
	vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => fakeServer(url, init)));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	fx.cleanup();
});

describe("resolveActor over a client that signs per tier", () => {
	it.each([
		["nothing named", undefined],
		["the dir agent's handle", "ops@acme"],
		["the dir agent's full handle", "OPS@acme.rine.network"],
	])("test_resolveActor_when_%s_then_the_dir_agent_with_no_request", async (_label, named) => {
		expect(await resolveActor(tierClient(), named)).toEqual({ agentId: AGENT });
		expect(listings).toEqual([]);
	});

	it("test_resolveActor_when_the_dir_agent_s_name_then_one_agent_tier_listing", async () => {
		expect((await resolveActor(tierClient(), "ops")).agentId).toBe(AGENT);
		expect(listings).toEqual([`agent:${AGENT}`]);
	});

	it("test_resolveActor_when_a_sibling_s_name_then_it_is_listed_as_the_org", async () => {
		expect((await resolveActor(tierClient(), "billing")).agentId).toBe(SIBLING);
		expect(listings).toEqual([`agent:${AGENT}`, `org:${FIXTURE_ORG_ID}`]);
	});

	it("test_resolveActor_when_agent_only_and_a_sibling_s_name_then_the_refusal_names_both", async () => {
		const refused = await resolveActor(tierClient(true), "billing").catch((err: unknown) => err);

		expect(refused).toBeInstanceOf(AdminTierUnavailableError);
		expect((refused as AdminTierUnavailableError).message).toBe(
			"This client acts only as ops@acme.rine.network; the configured agent billing is not that agent.",
		);
	});

	it("test_adminTierRefusal_when_no_agent_was_named_then_it_carries_the_generic_tier_text", () => {
		expect(new AdminTierUnavailableError().message).toBe(ADMIN_TIER_UNAVAILABLE);
	});

	it("test_resolveActor_when_a_client_without_a_local_agent_then_it_lists_once_as_before", async () => {
		const plain = new HttpClient({ tokenFn: async () => "org:plain", apiUrl: API });

		expect((await resolveActor(plain, "billing")).agentId).toBe(SIBLING);
		expect(listings).toEqual(["org:plain"]);
	});
});

interface RosterVector {
	name: string;
	named: string | null;
	adminLookup: boolean;
	resolvesTo: "own" | "sibling" | "refused";
	agentOnlyResolvesTo: "own" | "sibling" | "refused";
}

const ROSTER_VECTORS = JSON.parse(
	readFileSync(new URL("./fixtures/actor-roster-vectors.json", import.meta.url), "utf8"),
).vectors as RosterVector[];

describe("the shared actor-roster vectors", () => {
	it.each(ROSTER_VECTORS.map((v) => [v.name, v] as const))(
		"test_resolveActor_when_%s_then_it_matches_the_python_twin",
		async (_name, vector) => {
			const named = vector.named ?? undefined;
			const settled = resolveActor(tierClient(), named);

			if (vector.resolvesTo === "refused") await expect(settled).rejects.toThrow();
			else {
				const want = vector.resolvesTo === "own" ? AGENT : SIBLING;
				expect((await settled).agentId).toBe(want);
			}
			expect(listings.includes(`org:${FIXTURE_ORG_ID}`)).toBe(vector.adminLookup);
		},
	);
});

describe("the shared actor-roster vectors for an agent-only runtime", () => {
	it.each(ROSTER_VECTORS.map((v) => [v.name, v] as const))(
		"test_resolveActor_when_agent_only_and_%s_then_it_matches_the_python_twin",
		async (_name, vector) => {
			const settled = resolveActor(tierClient(true), vector.named ?? undefined);

			if (vector.agentOnlyResolvesTo === "refused") {
				const refused = await settled.catch((err: unknown) => err);
				expect(refused).toBeInstanceOf(AdminTierUnavailableError);
				expect((refused as AdminTierUnavailableError).message).toBe(
					`This client acts only as ${SELF.handle}; the configured agent ${vector.named?.trim()} is not that agent.`,
				);
			} else {
				const want = vector.agentOnlyResolvesTo === "own" ? AGENT : SIBLING;
				expect((await settled).agentId).toBe(want);
			}
			expect(listings.includes(`org:${FIXTURE_ORG_ID}`)).toBe(false);
		},
	);
});
