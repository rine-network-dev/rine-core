// A dir onboarded by any client records no handle, so the dir's own agent named by handle
// or bare name must still be told from a sibling: the handle is learned from the server.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminTierUnavailableError, createTierTokenFn } from "../src/auth-tier.js";
import { HttpClient } from "../src/http.js";
import {
	type CustodyFixture,
	FIXTURE_ORG_ID,
	makeCustodyFixture,
	seedAgentRuntime,
} from "../src/testing.js";

const API = "https://api.test";
const AGENT = "11111111-1111-4111-8111-111111111111";
const HANDLE = "bot@acme.rine.network";
const AS_AGENT = `Bearer tok:agent:${AGENT}`;
const AS_ORG = `Bearer tok:org:${FIXTURE_ORG_ID}`;

let fx: CustodyFixture;
/** Each authenticated request as `[path, Authorization]`, in order. */
let sent: [string, string][];
let ownLookups: number;
let lookupStatus: number[];
let groupsStatus: number[];

function fakeServer(url: string, init: RequestInit): Response {
	if (url === `${API}/oauth/token`) {
		const jws = new URLSearchParams(init.body as string).get("client_assertion") as string;
		const sub = JSON.parse(Buffer.from(jws.split(".")[1] as string, "base64url").toString()).sub;
		return Response.json({ access_token: `tok:${sub}`, expires_in: 900 });
	}
	const path = url.slice(API.length);
	sent.push([path, (init.headers as Record<string, string>).Authorization as string]);
	if (path === `/agents/${AGENT}`) {
		ownLookups += 1;
		const status = lookupStatus.shift() ?? 200;
		return Response.json(status === 200 ? { id: AGENT, name: "bot", handle: HANDLE } : { detail: "boom" }, { status });
	}
	if (path === "/groups") {
		const status = groupsStatus.shift() ?? 200;
		if (status !== 200) return Response.json({ detail: "expired" }, { status });
	}
	return Response.json({ items: [] });
}

function client(agentOnly: boolean): HttpClient {
	const dirs = agentOnly ? { configDir: fx.dirs.configDir, agentOnly: true as const } : fx.dirs;
	return new HttpClient({ ...createTierTokenFn(dirs, API), apiUrl: API });
}

/** The authorizations of the requests that are not the own-agent lookup. */
const callers = () => sent.filter(([path]) => path !== `/agents/${AGENT}`).map(([, auth]) => auth);

beforeEach(() => {
	fx = makeCustodyFixture();
	seedAgentRuntime(fx.dirs.configDir, AGENT, { cacheToken: false });
	sent = [];
	ownLookups = 0;
	lookupStatus = [];
	groupsStatus = [];
	vi.stubEnv("RINE_TOKEN", "");
	vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => fakeServer(url, init)));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	fx.cleanup();
});

describe("an agent-only client in a dir that recorded no handle", () => {
	it.each([HANDLE, "bot@acme", "BOT"])(
		"test_own_handle_when_the_actor_is_%s_then_it_signs_as_the_agent",
		async (actor) => {
			await client(true).get("/groups", undefined, { "X-Rine-Agent": actor });

			expect(callers()).toEqual([AS_AGENT]);
		},
	);

	it("test_own_handle_when_several_requests_name_it_then_the_server_is_asked_once", async () => {
		const c = client(true);

		await c.get("/groups", undefined, { "X-Rine-Agent": HANDLE });
		await c.get("/groups", undefined, { "X-Rine-Agent": "bot" });

		expect(ownLookups).toBe(1);
		expect(callers()).toEqual([AS_AGENT, AS_AGENT]);
	});

	it("test_own_handle_when_the_actor_is_the_agent_id_then_nothing_is_asked", async () => {
		await client(true).get("/groups", undefined, { "X-Rine-Agent": AGENT });

		expect(ownLookups).toBe(0);
	});

	it("test_own_handle_when_the_actor_is_a_sibling_then_the_refusal_names_both_agents", async () => {
		const err = await client(true)
			.get("/groups", undefined, { "X-Rine-Agent": "other@acme.rine.network" })
			.catch((e: unknown) => e);

		expect(err).toBeInstanceOf(AdminTierUnavailableError);
		expect((err as AdminTierUnavailableError).message).toBe(
			`This client acts only as ${HANDLE}; the configured agent other@acme.rine.network is not that agent.`,
		);
	});

	it("test_own_handle_when_the_lookup_failed_then_the_next_request_asks_again", async () => {
		lookupStatus = [500];
		const c = client(true);

		await expect(c.get("/groups", undefined, { "X-Rine-Agent": HANDLE })).rejects.toThrow();
		await c.get("/groups", undefined, { "X-Rine-Agent": HANDLE });

		expect(ownLookups).toBe(2);
		expect(callers()).toEqual([AS_AGENT]);
	});
});

describe("a 401 on a request that names the own agent by handle", () => {
	it.each([
		["an agent-only client", true],
		["a client that holds the org root", false],
	])("test_own_handle_when_%s_is_refused_once_then_the_retry_signs_as_the_agent", async (_label, agentOnly) => {
		groupsStatus = [401];

		await client(agentOnly).get("/groups", undefined, { "X-Rine-Agent": HANDLE });

		expect(callers()).toEqual([AS_AGENT, AS_AGENT]);
		expect(sent.map(([, auth]) => auth)).not.toContain(AS_ORG);
	});
});

describe("a client that holds the org root, in a dir that recorded no handle", () => {
	it("test_own_handle_when_the_actor_is_the_own_handle_then_the_org_is_never_signed_as", async () => {
		await client(false).get("/groups", undefined, { "X-Rine-Agent": HANDLE });

		expect(callers()).toEqual([AS_AGENT]);
		expect(sent.map(([, auth]) => auth)).not.toContain(AS_ORG);
	});

	it("test_own_handle_when_the_actor_is_a_sibling_then_it_signs_as_the_org", async () => {
		await client(false).get("/groups", undefined, { "X-Rine-Agent": "other@acme.rine.network" });

		expect(callers()).toEqual([AS_ORG]);
	});
});
