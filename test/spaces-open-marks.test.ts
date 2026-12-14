// High-water marks: they move only onto verified data, never down, and every listing is held to them.
import { describe, expect, it } from "vitest";
import {
	MemorySpaceState,
	type RingDirectory,
	SpaceChainBrokenError,
	SpaceRollbackError,
} from "../src/spaces/index.js";
import { toBase64Url } from "../src/crypto/keys.js";
import { rowSigned, versionHash, versionSigningInput } from "../src/spaces/space-version.js";
import { directoryOf } from "./spaces-ring-support.js";
import { type Client, bytesOf, clientOf, seeded, textOf } from "./spaces-open-support.js";
import type { FakeSpaceServer } from "./spaces-open-server.js";
import { cast } from "./spaces-support.js";

const PATH = "notes/plan.md";

/** The tag and rows of the only entry the server holds. */
function only(server: FakeSpaceServer) {
	const [tag, rows] = [...server.entries][0] ?? ["", []];
	return { tag, rows };
}

/** A fresh device of the same agent: nothing remembered yet. */
const freshDevice = (server: FakeSpaceServer, directory = directoryOf()) =>
	clientOf(server, { state: new MemorySpaceState(), directory });

/** A device that already holds the key ring (copied from `from`) but sees `directory`'s keys for authors. */
function deviceWithRing(server: FakeSpaceServer, from: Client, directory: RingDirectory): Client {
	const state = new MemorySpaceState();
	state.storeRing(server.spaceId, from.state.ring(server.spaceId) ?? {});
	return clientOf(server, { state, directory });
}

describe("high-water marks are recorded from verified data only", () => {
	it("a write records its own version; a reader records the newest verified row", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		expect(client.state.highWater(server.spaceId, tag)).toEqual({ n: 2, version_hash: rows[1]?.version_hash });
		const device = freshDevice(server);
		expect(device.state.highWater(server.spaceId, tag)).toBeUndefined();
		await device.space.log(PATH);
		expect(device.state.highWater(server.spaceId, tag)).toEqual({ n: 2, version_hash: rows[1]?.version_hash });
	});

	it("an unverified head does not advance the mark", async () => {
		const { server, client } = await seeded(PATH, "a");
		const nobody = deviceWithRing(server, client, directoryOf([]));
		const history = await nobody.space.log(PATH);
		expect(history.versions[0]?.status).toBe("unverified");
		expect(nobody.state.highWater(server.spaceId, only(server).tag)).toBeUndefined();
		await expect(nobody.space.get(PATH)).rejects.toMatchObject({ reason: "not_verified" });
	});

	it("a forged signature raises the alarm in the log, shows nothing and records nothing", async () => {
		const { server, client } = await seeded(PATH, "a");
		const wrongKey = directoryOf([{ ...cast.a, edPk: cast.b.edPk }, cast.b, cast.c]);
		const device = deviceWithRing(server, client, wrongKey);
		await expect(device.space.get(PATH)).rejects.toMatchObject({ reason: "not_verified" });
		expect((await device.space.log(PATH)).alarm).toBe("space_bad_signature");
		expect(device.state.highWater(server.spaceId, only(server).tag)).toBeUndefined();
	});

	it("a pruned head makes the current version fall back without lowering the mark", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		server.strip(rows[1] as (typeof rows)[number], "pruned");
		expect(textOf((await client.space.get(PATH)).bytes)).toBe("a");
		expect(client.state.highWater(server.spaceId, tag)?.n).toBe(2);
		const device = freshDevice(server);
		expect(textOf((await device.space.get(PATH)).bytes)).toBe("a");
		expect(device.state.highWater(server.spaceId, tag)?.n).toBe(2);
	});
});

type Row = ReturnType<typeof only>["rows"][number];

/** Replaces a row's signature with garbage and re-derives its hash, so the chain still holds. */
function forge(server: FakeSpaceServer, row: Row): void {
	row.signature = toBase64Url(new Uint8Array(64).fill(9));
	const signed = rowSigned(server.spaceId, row);
	if (signed === null) throw new Error("the forged row is malformed");
	row.version_hash = toBase64Url(versionHash(versionSigningInput(signed.fields), signed.signature));
}

describe("a forged row is a status, not a refusal to read the rest of the entry", () => {
	it("get reads the newest verified version past a forged newer row", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		forge(server, only(server).rows[1] as Row);
		const device = deviceWithRing(server, client, directoryOf());
		expect(textOf((await device.space.get(PATH)).bytes)).toBe("a");
		const history = await device.space.log(PATH);
		expect(history.alarm).toBe("space_bad_signature");
		expect(history.versions.map((version) => version.status)).toEqual(["verified", "bad_signature"]);
	});

	it("restore brings back a verified version over a forged row and chains from it", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		forge(server, only(server).rows[1] as Row);
		const device = deviceWithRing(server, client, directoryOf());
		expect((await device.space.restore(PATH, 1)).n).toBe(3);
		expect(textOf((await device.space.get(PATH)).bytes)).toBe("a");
	});

	it("a broken chain still throws its own alarm from the log read", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		server.entries.set(tag, [rows[0] as Row, { ...(rows[1] as Row), prev_version_hash: "x" }]);
		await expect(client.space.get(PATH)).rejects.toBeInstanceOf(SpaceChainBrokenError);
		await expect(client.space.restore(PATH, 1)).rejects.toBeInstanceOf(SpaceChainBrokenError);
	});
});

describe("a listing below a mark is a rollback and leaves the mark alone", () => {
	it("log and get refuse a shorter log and keep the mark", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		const mark = client.state.highWater(server.spaceId, tag);
		server.entries.set(tag, rows.slice(0, 1));
		await expect(client.space.log(PATH)).rejects.toBeInstanceOf(SpaceRollbackError);
		await expect(client.space.get(PATH)).rejects.toBeInstanceOf(SpaceRollbackError);
		expect(client.state.highWater(server.spaceId, tag)).toEqual(mark);
	});

	it("a vanished entry is a rollback too", async () => {
		const { server, client } = await seeded(PATH, "a");
		server.entries.clear();
		await expect(client.space.get(PATH)).rejects.toBeInstanceOf(SpaceRollbackError);
	});

	it("a write refuses to chain from a rolled-back log", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		server.entries.set(tag, rows.slice(0, 1));
		await expect(client.space.put(PATH, bytesOf("c"))).rejects.toBeInstanceOf(SpaceRollbackError);
	});

	it("ls refuses an entry whose current version is below the mark or forks at it", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		server.entries.set(tag, rows.slice(0, 1));
		await expect(client.space.ls()).rejects.toBeInstanceOf(SpaceRollbackError);
		server.entries.set(tag, [rows[0] as (typeof rows)[number], { ...(rows[1] as (typeof rows)[number]), version_hash: "forked" }]);
		await expect(client.space.ls()).rejects.toBeInstanceOf(SpaceRollbackError);
	});

	it("usage refuses an entry that lost its newest version", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		server.entries.set(tag, rows.slice(0, 1));
		await expect(client.space.usage()).rejects.toBeInstanceOf(SpaceRollbackError);
	});

	it("changes refuse another hash at the marked version but allow older history", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		expect((await client.space.changes()).items).toHaveLength(2);
		const second = server.changes[1];
		if (second !== undefined) second.version_hash = "forked";
		await expect(client.space.changes()).rejects.toBeInstanceOf(SpaceRollbackError);
	});

	it("a log whose rows do not chain is refused outright", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const { tag, rows } = only(server);
		server.entries.set(tag, [rows[0] as (typeof rows)[number], { ...(rows[1] as (typeof rows)[number]), prev_version_hash: "x" }]);
		await expect(client.space.log(PATH)).rejects.toBeInstanceOf(SpaceChainBrokenError);
	});

	it("marks are per entry: another entry is unaffected", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		await client.space.put("other.md", bytesOf("z"));
		const { tag, rows } = only(server);
		server.entries.set(tag, rows.slice(0, 1));
		expect(textOf((await client.space.get("other.md")).bytes)).toBe("z");
	});
});
