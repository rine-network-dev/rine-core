// An author's key is judged at the time each row was written, and a log costs one key fetch per author.
import { describe, expect, it } from "vitest";
import { TtlCache } from "../src/cache.js";
import { signingKid } from "../src/crypto/keys.js";
import { MemorySpaceState, type RingDirectory, httpRingDirectory } from "../src/spaces/index.js";
import { World } from "./crypto/world.js";
import { clientOf, seeded } from "./spaces-open-support.js";
import { directoryOf } from "./spaces-ring-support.js";

const PATH = "notes/plan.md";
const EARLY = "2026-12-01T00:00:00Z";
const LATE = "2026-12-09T00:00:00Z";

/** A client whose keys are never cached, so every lookup that reaches the wire is counted. */
function uncachedHttp(world: World) {
	return { ...world.client(), keyCache: new TtlCache<never>({ ttlMs: 0 }) };
}

describe("a key that stopped being valid between two rows of one author", () => {
	it("verifies the earlier row and leaves the later one unverified", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const [rows] = [...server.entries.values()];
		if (rows === undefined) throw new Error("no entry");
		rows[0]!.created_at = EARLY;
		rows[1]!.created_at = LATE;
		const valid = directoryOf();
		const directory: RingDirectory = {
			...valid,
			signingKey: async (kid, signedAt) => (signedAt !== undefined && signedAt < "2026-12-05" ? valid.signingKey(kid, signedAt) : undefined),
		};
		const state = new MemorySpaceState();
		state.storeRing(server.spaceId, client.state.ring(server.spaceId) ?? {});
		const reader = clientOf(server, { state, directory });
		const history = await reader.space.log(PATH);
		expect(history.versions.map((version) => version.status)).toEqual(["verified", "unverified"]);
		expect(new TextDecoder().decode((await reader.space.get(PATH)).bytes)).toBe("a");
	});
});

describe("the directory over the network", () => {
	it("fetches an author's keys once for a log of five rows", async () => {
		const world = new World();
		const author = world.addAgent();
		const http = uncachedHttp(world);
		const directory = httpRingDirectory(http as never);
		for (let row = 0; row < 5; row += 1) {
			expect(await directory.signingKey(signingKid(author.id, author.gen), EARLY)).toBeDefined();
		}
		expect(http.served).toHaveLength(1);
	});

	it("still judges each call at its own time once the keys are fetched", async () => {
		const world = new World();
		const first = world.addAgent();
		world.addAgent({ id: first.id, gen: 1 });
		const http = uncachedHttp(world);
		const directory = httpRingDirectory(http as never);
		const kid = signingKid(first.id, 0);
		expect(await directory.signingKey(kid, "2025-12-01T00:00:00Z")).toBeDefined();
		expect(await directory.signingKey(kid, "2026-06-01T00:00:00Z")).toBeUndefined();
		expect(http.served).toHaveLength(2);
	});

	it("sees an author's later rotation once the cached keys outlive their TTL", async () => {
		const world = new World();
		const author = world.addAgent();
		const http = uncachedHttp(world);
		let clock = 0;
		const directory = httpRingDirectory(http as never, { now: () => clock });
		const kid = signingKid(author.id, 0);
		const afterRotation = "2026-06-01T00:00:00Z";
		expect(await directory.signingKey(kid, afterRotation)).toBeDefined();
		world.addAgent({ id: author.id, gen: 1 });
		clock = 60_000;
		expect(await directory.signingKey(kid, afterRotation)).toBeDefined();
		clock = 11 * 60_000;
		expect(await directory.signingKey(kid, afterRotation)).toBeUndefined();
	});
});
