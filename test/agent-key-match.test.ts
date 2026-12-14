/**
 * `agentKeyMatch` answers `rine keys status` and `rine_whoami`'s `key_match`:
 * are the keys on this machine the keys the server publishes? Real key files on
 * disk, compared with the server's own published response.
 */
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentKeyMatch, agentKeyMatches } from "../src/agent-key-match.js";
import type { HttpClient } from "../src/http.js";
import { World } from "./crypto/world.js";

let dir: string;
let world: World;

beforeEach(() => {
	dir = fs.mkdtempSync(join(tmpdir(), "rine-key-match-"));
	world = new World();
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

/** An agent whose keys are on disk AND published, as after a normal register. */
function registered(): string {
	const id = randomUUID();
	world.save(dir, world.addAgent({ id }));
	return id;
}

describe("agentKeyMatch", () => {
	it("test_key_match_when_disk_equals_published_is_match", () => {
		const id = registered();
		expect(agentKeyMatch(dir, id, world.published(id))).toBe("match");
	});

	it("test_key_match_when_signing_key_differs_is_mismatch", () => {
		const id = registered();
		const other = world.published(world.addAgent().response.agent_id);
		const served = {
			...world.published(id),
			signing_public_key: other.signing_public_key,
		};
		expect(agentKeyMatch(dir, id, served)).toBe("mismatch");
	});

	it("test_key_match_when_pq_key_is_on_one_side_only_is_mismatch", () => {
		const id = registered();
		const { pq_encryption_public_key: _dropped, ...served } =
			world.published(id);
		expect(agentKeyMatch(dir, id, served)).toBe("mismatch");
	});

	it("test_key_match_when_server_publishes_none_is_local_only", () => {
		expect(agentKeyMatch(dir, registered(), undefined)).toBe("local_only");
	});

	it("test_key_match_when_no_keys_on_disk_reads_server_only_or_none", () => {
		const elsewhere = world.addAgent().response.agent_id;
		expect(agentKeyMatch(dir, elsewhere, world.published(elsewhere))).toBe(
			"server_only",
		);
		expect(agentKeyMatch(dir, randomUUID(), undefined)).toBe("none");
	});
});

describe("agentKeyMatches", () => {
	it("test_key_matches_when_many_agents_reads_published_keys_once", async () => {
		const [a, b, unpublished] = [registered(), registered(), registered()];
		const get = vi.fn(async () => ({
			keys: { [a]: world.published(a), [b]: world.published(b) },
		}));

		const result = await agentKeyMatches(dir, [a, b, unpublished], {
			get,
		} as unknown as HttpClient);

		expect(get).toHaveBeenCalledTimes(1);
		expect([...result.entries()]).toEqual([
			[a, "match"],
			[b, "match"],
			[unpublished, "local_only"],
		]);
	});
});
