// A received notice is a pending claim: a full-log read settles it against the listing, and a claim
// the listing cannot yet show never pins an entry.
import { describe, expect, it } from "vitest";
import { toBase64Url } from "../src/crypto/keys.js";
import {
	MemorySpaceState,
	type RingSelf,
	SPACE_UPDATE_TYPE,
	SpaceRollbackError,
	ingestSpaceNotice,
} from "../src/spaces/index.js";
import { type Client, bytesOf, clientOf, seeded } from "./spaces-open-support.js";
import type { FakeSpaceServer } from "./spaces-open-server.js";
import { groupId, self } from "./spaces-ring-support.js";
import { cast } from "./spaces-support.js";

const PATH = "notes/plan.md";
const BOGUS = toBase64Url(new Uint8Array(32).fill(9));

const entryOf = (server: FakeSpaceServer) => {
	const [tag, rows] = [...server.entries][0] ?? ["", []];
	return { tag, rows };
};

/** Delivers a notice as a verified post of `senderKid`, the way the inbound path does. */
function deliver(state: MemorySpaceState, tag: string, n: number, versionHash: string, senderKid: string): void {
	const plaintext = JSON.stringify({ space_id: groupId, path_tag: tag, n, version_hash: versionHash, kind: "write" });
	const result = { plaintext, senderKid, verified: true, verificationStatus: "verified", verifyingKey: null } as const;
	expect(ingestSpaceNotice(state, groupId, SPACE_UPDATE_TYPE, result)).toBe(true);
}

/** A device of another member that holds the ring but has seen nothing. */
function memberOf(server: FakeSpaceServer, from: Client, member: typeof cast.a): Client {
	const state = new MemorySpaceState();
	state.storeRing(server.spaceId, from.state.ring(server.spaceId) ?? {});
	const identity: RingSelf = { ...self, agentId: member.id, signingKid: member.kid, signingSeed: member.edSeed };
	return clientOf(server, { state, self: identity });
}

describe("a notice above the listing", () => {
	it("raises nothing on get, ls or usage and leaves the mark on the verified head", async () => {
		const { server, client } = await seeded(PATH, "a", "b", "c");
		const { tag, rows } = entryOf(server);
		const reader = memberOf(server, client, cast.a);
		deliver(reader.state, tag, 50, BOGUS, cast.a.kid);
		await reader.space.get(PATH);
		await reader.space.ls();
		await reader.space.usage();
		expect(reader.state.highWater(server.spaceId, tag)).toEqual({ n: 3, version_hash: rows[2]?.version_hash });
		expect(reader.state.notices(server.spaceId, tag)).toHaveLength(1);
	});

	it("settles once the listing reaches it with the notified hash", async () => {
		const { server, client } = await seeded(PATH, "a", "b", "c");
		const { tag, rows } = entryOf(server);
		const reader = memberOf(server, client, cast.a);
		deliver(reader.state, tag, 3, rows[2]?.version_hash ?? "", cast.a.kid);
		server.entries.set(tag, rows.slice(0, 2));
		await reader.space.get(PATH);
		expect(reader.state.notices(server.spaceId, tag)).toHaveLength(1);
		server.entries.set(tag, rows);
		await reader.space.get(PATH);
		expect(reader.state.notices(server.spaceId, tag)).toEqual([]);
	});
});

describe("a notice that names a version the listing holds", () => {
	it("is dropped without an alarm when another member signed that version", async () => {
		const { server, client } = await seeded(PATH, "a", "b", "c");
		const { tag } = entryOf(server);
		const reader = memberOf(server, client, cast.a);
		deliver(reader.state, tag, 2, BOGUS, cast.b.kid);
		await reader.space.get(PATH);
		expect(reader.state.notices(server.spaceId, tag)).toEqual([]);
	});

	it("raises one rollback when its author signed another hash at that version, then reads on", async () => {
		const { server, client } = await seeded(PATH, "a");
		await memberOf(server, client, cast.b).space.put(PATH, bytesOf("b"));
		const { tag } = entryOf(server);
		const reader = memberOf(server, client, cast.a);
		deliver(reader.state, tag, 2, BOGUS, cast.b.kid);
		await expect(reader.space.get(PATH)).rejects.toBeInstanceOf(SpaceRollbackError);
		expect((await reader.space.get(PATH)).info.n).toBe(2);
	});
});

describe("a notice below the listing's head", () => {
	it("raises a rollback on every read while the listing lacks its row", async () => {
		const { server, client } = await seeded(PATH, "a", "b", "c", "d");
		const { tag, rows } = entryOf(server);
		const reader = memberOf(server, client, cast.a);
		deliver(reader.state, tag, 2, rows[1]?.version_hash ?? "", cast.a.kid);
		server.entries.set(tag, rows.slice(2));
		await expect(reader.space.get(PATH)).rejects.toBeInstanceOf(SpaceRollbackError);
		await expect(reader.space.get(PATH)).rejects.toBeInstanceOf(SpaceRollbackError);
		server.entries.set(tag, rows);
		await reader.space.get(PATH);
		expect(reader.state.notices(server.spaceId, tag)).toEqual([]);
	});
});
