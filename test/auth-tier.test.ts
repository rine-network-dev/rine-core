import * as fs from "node:fs";
import { ed25519 } from "@noble/curves/ed25519.js";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ADMIN_TIER_UNAVAILABLE,
	AdminTierUnavailableError,
	createTierTokenFn,
	siblingRefusal,
} from "../src/auth-tier.js";
import { loadTokenCache } from "../src/config.js";
import { saveAgentKeys } from "../src/crypto/keys.js";
import { writeIdentityFile } from "../src/identity-file.js";
import { HttpClient } from "../src/http.js";
import { ROOT_KEY_FILE } from "../src/owner.js";
import {
	type CustodyFixture,
	derivedAgentKeys,
	FIXTURE_ORG_ID,
	makeCustodyFixture,
	seedAgentKeys,
	seedAgentRuntime,
} from "../src/testing.js";

const API = "https://api.test";
const AGENT = "11111111-1111-4111-8111-111111111111";
const SIBLING = "22222222-2222-4222-8222-222222222222";
const AS_AGENT = `Bearer tok:agent:${AGENT}`;
const AS_ORG = `Bearer tok:org:${FIXTURE_ORG_ID}`;

let fx: CustodyFixture;
/** Each authenticated request's Authorization header, in order. */
let sent: string[];
let mints: string[];
/** Each OAuth assertion (compact JWS), in order. */
let assertions: string[];
let status: number[];

/** The principal an OAuth assertion is signed as (its `sub`). */
function assertionSubject(body: string): string {
	const jws = new URLSearchParams(body).get("client_assertion") as string;
	const payload = jws.split(".")[1] as string;
	return JSON.parse(Buffer.from(payload, "base64url").toString()).sub;
}

function fakeServer(url: string, init: RequestInit): Response {
	if (url === `${API}/oauth/token`) {
		const sub = assertionSubject(init.body as string);
		assertions.push(new URLSearchParams(init.body as string).get("client_assertion") as string);
		mints.push(sub);
		return Response.json({ access_token: `tok:${sub}`, expires_in: 900 });
	}
	sent.push((init.headers as Record<string, string>).Authorization as string);
	return Response.json({ items: [] }, { status: status.shift() ?? 200 });
}

function client(tier = createTierTokenFn(fx.dirs, API)): HttpClient {
	return new HttpClient({ ...tier, apiUrl: API });
}

beforeEach(() => {
	fx = makeCustodyFixture();
	sent = [];
	mints = [];
	assertions = [];
	status = [];
	vi.stubEnv("RINE_TOKEN", "");
	vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => fakeServer(url, init)));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	fx.cleanup();
});

describe("createTierTokenFn with the org root on the machine", () => {
	beforeEach(() => seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false }));

	it("test_tier_when_an_agent_route_and_the_root_is_present_then_it_signs_as_the_agent", async () => {
		await client().get(`/agents/${AGENT}/messages`);

		expect(sent).toEqual([AS_AGENT]);
		expect(mints).toEqual([`agent:${AGENT}`]);
	});

	it("test_tier_when_an_admin_route_then_it_signs_as_the_org", async () => {
		await client().post("/agents", { name: "new" });

		expect(sent).toEqual([AS_ORG]);
	});

	it("test_tier_when_the_actor_header_names_a_sibling_then_it_signs_as_the_org", async () => {
		await client().get(`/agents/${SIBLING}/messages`, undefined, { "X-Rine-Agent": SIBLING });

		expect(sent).toEqual([AS_ORG]);
	});

	it("test_tier_when_the_actor_header_names_the_dir_agent_then_it_stays_the_agent", async () => {
		await client().get("/groups", undefined, { "x-rine-agent": AGENT });

		expect(sent).toEqual([AS_AGENT]);
	});

	it("test_tier_when_the_actor_is_the_dir_agent_by_handle_then_it_stays_the_agent", async () => {
		writeIdentityFile(fx.dirs.configDir, {
			home: fx.dirs.configDir,
			handle: "bot@acme.rine.network",
			created_at: "2026-11-20T00:00:00Z",
		});
		const c = client();

		await c.get("/groups", undefined, { "X-Rine-Agent": "bot@acme.rine.network" });
		await c.get("/groups", undefined, { "X-Rine-Agent": "BOT@acme" });

		expect(sent).toEqual([AS_AGENT, AS_AGENT]);
	});

	it("test_tier_when_the_actor_is_the_dir_agent_id_in_upper_case_then_it_stays_the_agent", async () => {
		await client().get("/groups", undefined, { "X-Rine-Agent": AGENT.toUpperCase() });

		expect(sent).toEqual([AS_AGENT]);
	});

	it("test_tier_when_the_actor_is_a_handle_the_dir_does_not_hold_then_it_signs_as_the_org", async () => {
		writeIdentityFile(fx.dirs.configDir, {
			home: fx.dirs.configDir,
			handle: "bot@acme.rine.network",
			created_at: "2026-11-20T00:00:00Z",
		});

		await client().get("/groups", undefined, { "X-Rine-Agent": "other@acme.rine.network" });

		expect(sent).toEqual([AS_ORG]);
	});

	it("test_tier_when_a_path_names_a_sibling_whose_keys_the_dir_holds_then_it_signs_as_the_org", async () => {
		seedAgentKeys(fx.dirs.configDir, SIBLING);

		await client().get(`/agents/${SIBLING}/mls/welcomes`);

		expect(sent).toEqual([AS_ORG]);
	});

	it("test_tier_when_a_path_names_a_sibling_the_dir_holds_no_keys_for_then_it_signs_as_the_agent", async () => {
		await client().get(`/agents/${SIBLING}/mls/welcomes`);

		expect(sent).toEqual([AS_AGENT]);
	});

	it("test_tier_when_a_sibling_key_is_looked_up_then_it_signs_as_the_agent", async () => {
		seedAgentKeys(fx.dirs.configDir, SIBLING);

		await client().get(`/agents/${SIBLING}/keys`);

		expect(sent).toEqual([AS_AGENT]);
	});

	it("test_tier_when_an_asAdmin_view_then_an_agent_route_signs_as_the_org", async () => {
		await client().asAdmin().get("/agents");

		expect(sent).toEqual([AS_ORG]);
	});

	it("test_tier_when_a_401_then_the_retry_mints_again_for_the_same_principal", async () => {
		status = [401];

		await client().get("/groups");

		expect(sent).toEqual([AS_AGENT, AS_AGENT]);
		expect(mints).toEqual([`agent:${AGENT}`, `agent:${AGENT}`]);
	});

	it("test_tier_when_the_agent_key_rotated_then_the_401_refresh_signs_with_the_new_key", async () => {
		const c = client();
		await c.get("/groups");
		const rotated = derivedAgentKeys(AGENT, 1);
		saveAgentKeys(fx.dirs.configDir, AGENT, rotated);
		status = [401];

		await c.get("/groups");

		const refresh = assertions.at(-1) as string;
		const [head, body, sig] = refresh.split(".") as [string, string, string];
		const signed = new TextEncoder().encode(`${head}.${body}`);
		const verify = (pub: Uint8Array) =>
			ed25519.verify(Buffer.from(sig, "base64url"), signed, pub);
		expect(assertions).toHaveLength(2);
		expect(verify(rotated.signing.publicKey)).toBe(true);
	});

	it("test_tier_when_both_tiers_sign_then_each_token_is_cached_under_its_own_principal", async () => {
		const c = client();
		await c.get("/groups");
		await c.get("/org");

		expect(Object.keys(loadTokenCache(fx.dirs.configDir))).toEqual([`agent:${AGENT}`]);
		expect(Object.keys(loadTokenCache(fx.dirs.ownerDir))).toEqual([`org:${FIXTURE_ORG_ID}`]);
	});

	it("test_tier_when_a_named_profile_is_not_an_agent_then_the_default_agent_signs_agent_routes", async () => {
		await client(createTierTokenFn(fx.dirs, API, "ops")).get("/groups");

		expect(sent).toEqual([AS_AGENT]);
	});
});

describe("createTierTokenFn and the root", () => {
	it("test_tier_when_the_root_is_unreadable_then_agent_routes_work_and_only_an_admin_route_reads_it", async () => {
		seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
		fs.writeFileSync(join(fx.dirs.ownerDir, ROOT_KEY_FILE), "corrupt\n");
		const c = client();

		await c.get("/groups");
		await expect(c.get("/org")).rejects.toThrow(/Corrupt root\.key/);

		expect(sent).toEqual([AS_AGENT]);
	});

	it("test_tier_when_the_dir_holds_no_agent_profile_then_agent_routes_sign_as_the_org", async () => {
		await client().get("/groups");

		expect(sent).toEqual([AS_ORG]);
	});
});

describe("createTierTokenFn for an agent-only runtime", () => {
	const agentOnly = () => ({ configDir: fx.dirs.configDir, agentOnly: true as const });

	it("test_tier_when_agent_only_and_an_admin_route_then_it_throws_and_mints_nothing", async () => {
		seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });

		await expect(client(createTierTokenFn(agentOnly(), API)).post("/agents")).rejects.toThrow(
			AdminTierUnavailableError,
		);
		expect(mints).toEqual([]);
	});

	it("test_tier_when_agent_only_and_a_sibling_actor_then_it_throws", async () => {
		seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
		const c = client(createTierTokenFn(agentOnly(), API));

		await expect(c.get("/groups", undefined, { "X-Rine-Agent": SIBLING })).rejects.toThrow(
			AdminTierUnavailableError,
		);
	});

	describe("the refusal of an actor header that is not the dir's own agent", () => {
		const OWN_HANDLE = "ops@acme.rine.network";
		const refusalFor = async (actor: string): Promise<AdminTierUnavailableError> => {
			seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
			writeIdentityFile(fx.dirs.configDir, {
				home: fx.dirs.configDir,
				handle: OWN_HANDLE,
				created_at: "2026-11-20T00:00:00Z",
			});
			const c = client(createTierTokenFn(agentOnly(), API));
			const err = await c.get("/groups", undefined, { "X-Rine-Agent": actor }).catch((e) => e);
			expect(err).toBeInstanceOf(AdminTierUnavailableError);
			return err as AdminTierUnavailableError;
		};

		it.each([
			["a sibling id", SIBLING],
			["a sibling handle", "billing@acme.rine.network"],
		])("test_tier_when_agent_only_and_the_actor_is_%s_then_the_sibling_sentence_names_both", async (_n, actor) => {
			const err = await refusalFor(actor);

			expect(err.message).toBe(
				`This client acts only as ${OWN_HANDLE}; the configured agent ${actor} is not that agent.`,
			);
		});

		it("test_tier_when_agent_only_and_the_actor_is_a_sibling_bare_name_then_it_asks_for_a_handle_or_uuid", async () => {
			const err = await refusalFor("billing");

			expect(err.message).toBe(
				`This client acts only as ${OWN_HANDLE}; an agent-only client checks an agent by handle or UUID, so give one of those instead of billing.`,
			);
		});

		it("test_tier_when_agent_only_and_the_actor_is_the_own_bare_name_then_it_acts_as_its_own_agent", async () => {
			seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
			writeIdentityFile(fx.dirs.configDir, {
				home: fx.dirs.configDir,
				handle: OWN_HANDLE,
				created_at: "2026-11-20T00:00:00Z",
			});
			const c = client(createTierTokenFn(agentOnly(), API));

			await expect(c.get("/groups", undefined, { "X-Rine-Agent": "ops" })).resolves.toEqual({ items: [] });
		});

		it("test_tier_when_agent_only_and_an_admin_route_then_the_refusal_names_no_sibling", async () => {
			seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
			const err = await client(createTierTokenFn(agentOnly(), API)).post("/agents").catch((e) => e);

			expect((err as AdminTierUnavailableError).message).toBe(ADMIN_TIER_UNAVAILABLE);
		});
	});

	it("test_tier_when_agent_only_without_an_agent_profile_then_nothing_signs", async () => {
		await expect(client(createTierTokenFn(agentOnly(), API)).get("/groups")).rejects.toThrow(
			/No identity found/,
		);
		expect(mints).toEqual([]);
	});
});

describe("AdminTierUnavailableError", () => {
	const sibling = { ownAgent: "ops@acme.rine.network", named: "billing" };

	it("test_adminTierUnavailableError_when_a_sibling_is_named_then_its_message_is_the_sibling_sentence", () => {
		expect(new AdminTierUnavailableError(sibling).message).toBe(siblingRefusal(sibling));
		expect(new AdminTierUnavailableError({ ...sibling, unverified: true }).message).toBe(
			siblingRefusal({ ...sibling, unverified: true }),
		);
	});

	it("test_adminTierUnavailableError_when_no_sibling_is_named_then_its_message_is_the_generic_tier_text", () => {
		expect(new AdminTierUnavailableError().message).toBe(ADMIN_TIER_UNAVAILABLE);
	});
});

describe("createTierTokenFn under RINE_TOKEN", () => {
	it("test_tier_when_RINE_TOKEN_is_set_then_it_answers_every_scope_without_minting", async () => {
		vi.stubEnv("RINE_TOKEN", "static");
		seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
		const tier = createTierTokenFn(fx.dirs, API);
		const c = client(tier);

		await c.get("/groups");
		await c.post("/agents");

		expect(sent).toEqual(["Bearer static", "Bearer static"]);
		expect(mints).toEqual([]);
		expect(tier.canRefresh).toBe(false);
		expect(tier.localAgent()).toBeUndefined();
	});
});
