import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PROFILE } from "../src/config-location.js";
import { loadAgentKeys } from "../src/crypto/index.js";
import { HttpClient } from "../src/http.js";
import { loadProfiles } from "../src/profiles.js";
import {
	findOrgAgent,
	removeAgentKeys,
	restoreAgentInto,
} from "../src/restore-agent.js";
import { World } from "./crypto/world.js";

const AGENT = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const ROOT = new Uint8Array(32).fill(7);

let tmp: string;
let target: string;
let world: World;
let client: HttpClient;
let agents: { id: string; name: string; handle?: string }[];

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function serve(input: string | URL | Request): Response {
	const url = new URL(input as string);
	if (url.pathname === "/orgs/me/branches") {
		return json({ branches: [{ name: "main", revoked_at: null }] });
	}
	if (url.pathname === "/agents") return json({ items: agents });
	if (url.pathname === "/groups") return json({ items: [] });
	const keysOf = agents.find((a) => url.pathname === `/agents/${a.id}/keys`);
	if (keysOf !== undefined) {
		const generations = world.agents.get(keysOf.id)!;
		const wanted = url.searchParams.get("gen");
		const found =
			wanted === null
				? generations.at(-1)
				: generations.find((g) => g.gen === Number(wanted));
		return found ? json(found.response) : json({ detail: "not found" }, 404);
	}
	throw new Error(`unexpected request ${url.pathname}`);
}

beforeEach(() => {
	tmp = fs.mkdtempSync(join(tmpdir(), "rine-restore-agent-"));
	target = join(tmp, "target");
	fs.mkdirSync(target, { recursive: true });
	world = new World(ROOT);
	world.addAgent({ id: AGENT });
	agents = [{ id: AGENT, name: "scribe", handle: "scribe@acme.rine.network" }];
	client = new HttpClient({
		apiUrl: "https://api.test",
		tokenFn: async () => "tok",
		canRefresh: false,
		fetch: (async (input: string | URL | Request) => serve(input)) as typeof fetch,
	});
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("findOrgAgent", () => {
	it("test_find_org_agent_when_named_by_id_in_any_case_name_or_handle_then_the_same_agent", async () => {
		for (const ref of [AGENT.toUpperCase(), "Scribe", "scribe@acme.rine.network"]) {
			expect((await findOrgAgent(client, ref)).id).toBe(AGENT);
		}
	});

	it("test_find_org_agent_when_nobody_matches_then_it_throws_naming_the_ref", async () => {
		await expect(findOrgAgent(client, "ghost")).rejects.toThrow(
			"No agent 'ghost' in this org",
		);
	});
});

describe("restoreAgentInto", () => {
	it("test_restore_agent_into_when_keys_match_then_keys_and_default_profile_are_written", async () => {
		const agent = await findOrgAgent(client, AGENT);
		const restored = await restoreAgentInto(client, world.org, target, agent);

		expect(restored.closedGroups).toEqual([]);
		expect(loadAgentKeys(target, AGENT).signing.publicKey).toEqual(
			world.agents.get(AGENT)![0]!.derived.ed25519.publicKey,
		);
		expect(loadProfiles(target)[DEFAULT_PROFILE]).toMatchObject({
			org_id: world.org.orgId,
			agent_id: AGENT,
			branch: restored.branch,
		});
	});

	it("test_restore_agent_into_when_the_org_root_is_another_orgs_then_it_refuses_and_writes_nothing", async () => {
		const agent = await findOrgAgent(client, AGENT);
		const other = new World(new Uint8Array(32).fill(9));

		await expect(restoreAgentInto(client, other.org, target, agent)).rejects.toThrow(
			/^Cannot take over scribe: /,
		);
		expect(() => loadAgentKeys(target, AGENT)).toThrow();
	});
});

describe("removeAgentKeys", () => {
	it("test_remove_agent_keys_when_present_then_the_agent_key_dir_is_gone", async () => {
		const agent = await findOrgAgent(client, AGENT);
		await restoreAgentInto(client, world.org, target, agent);

		removeAgentKeys(target, AGENT);

		expect(fs.existsSync(join(target, "keys", AGENT))).toBe(false);
	});

	it("test_remove_agent_keys_when_the_id_is_not_a_uuid_then_it_throws_and_touches_nothing", () => {
		fs.mkdirSync(join(target, "keys", "other"), { recursive: true });

		expect(() => removeAgentKeys(target, "../other")).toThrow("Invalid agent ID");
		expect(fs.existsSync(join(target, "keys", "other"))).toBe(true);
	});
});
