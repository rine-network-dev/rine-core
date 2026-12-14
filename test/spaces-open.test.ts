import { describe, expect, it } from "vitest";
import { ManifestInvalidError } from "../src/errors-files-reader.js";
import {
	MemorySpaceState,
	RotationRequiredError,
	SpaceMetaTooLargeError,
	SpaceNoteError,
	SpaceKeysPendingError,
	SpaceEntryNotFoundError,
	SpaceVersionUnavailableError,
	StaleEpochError,
	VersionConflictError,
	nextLink,
	verifyListing,
} from "../src/spaces/index.js";
import { FakeSpaceServer } from "./spaces-open-server.js";
import { groupId } from "./spaces-ring-support.js";
import { type Client, bytesOf, clientOf, putCount, seeded, textOf } from "./spaces-open-support.js";

const PATH = "notes/plan.md";

describe("openSpace verbs: a round trip", () => {
	it("writes, lists, reads and logs a file", async () => {
		const { client } = await seeded(PATH, "one", "two");
		const { space } = client;
		expect(textOf((await space.get(PATH)).bytes)).toBe("two");
		expect(textOf((await space.get(PATH, { version: 1 })).bytes)).toBe("one");
		const listing = await space.ls();
		expect(listing.items.map((item) => item.path)).toEqual([PATH]);
		expect(listing.items[0]?.current).toMatchObject({ n: 2, status: "verified", meta: { name: "plan.md", size: 3 } });
		const history = await space.log(PATH);
		expect(history.versions.map((v) => [v.n, v.state, v.status])).toEqual([
			[1, "superseded", "verified"],
			[2, "live", "verified"],
		]);
		expect(history.alarm).toBeNull();
	});

	it("creates the space under the group id, with epoch 0 signed over it", async () => {
		const server = new FakeSpaceServer();
		const { space } = clientOf(server);
		expect((await space.create()).space_id).toBe(groupId);
		expect(server.spaceId).toBe(groupId);
	});

	it("opens the space on a second device from its key envelope alone", async () => {
		const { server } = await seeded(PATH, "shared");
		const device = clientOf(server, { state: new MemorySpaceState() });
		expect(textOf((await device.space.get(PATH)).bytes)).toBe("shared");
	});

	it("answers an unknown path with SpaceEntryNotFoundError", async () => {
		const { client } = await seeded(PATH, "x");
		await expect(client.space.get("missing.md")).rejects.toBeInstanceOf(SpaceEntryNotFoundError);
		await expect(client.space.log("missing.md")).rejects.toBeInstanceOf(SpaceEntryNotFoundError);
	});

	it("tells an agent with a seat but no key that its keys are pending", async () => {
		const { server } = await seeded(PATH, "x");
		server.envelope = undefined;
		const device = clientOf(server);
		await expect(device.space.ls()).rejects.toBeInstanceOf(SpaceKeysPendingError);
	});
});

describe("openSpace verbs: a put that is refused uploads nothing", () => {
	type Options = Parameters<Client["space"]["put"]>[2];
	const deep = `${"d/".repeat(450)}file.md`;
	const refused: [string, string, Options, new (...args: never[]) => Error][] = [
		["a note over the limit", PATH, { note: "x".repeat(281) }, SpaceNoteError],
		["a note with a forbidden character", PATH, { note: "a\u0000b" }, SpaceNoteError],
		["a media type that is not lowercase", PATH, { mediaType: "Text/Plain" }, ManifestInvalidError],
		["a name with a separator", PATH, { name: "a/b" }, ManifestInvalidError],
		["an empty name", PATH, { name: "" }, ManifestInvalidError],
		["metadata over the sealed limit", deep, { note: "\u{1F600}".repeat(280), name: "x".repeat(255) }, SpaceMetaTooLargeError],
	];

	it.each(refused)("%s", async (_label, path, options, type) => {
		const server = new FakeSpaceServer();
		const { space } = clientOf(server);
		await space.create();
		await expect(space.put(path, bytesOf("data"), options)).rejects.toBeInstanceOf(type);
		expect(server.blobs.size).toBe(0);
		expect(putCount(server)).toBe(0);
	});

	it("names the refusal of a note in the error's code", async () => {
		const { space } = clientOf(new FakeSpaceServer());
		await space.create();
		await expect(space.put(PATH, bytesOf("x"), { note: "x".repeat(281) })).rejects.toMatchObject({ code: "too_long" });
	});
});

describe("openSpace verbs: delete, restore, purge, prune", () => {
	it("rm leaves a tombstone: the entry reads as deleted and an older version still reads", async () => {
		const { client } = await seeded(PATH, "keep me");
		await client.space.rm(PATH, { note: "tidy" });
		await expect(client.space.get(PATH)).rejects.toMatchObject({ reason: "deleted" });
		expect(textOf((await client.space.get(PATH, { version: 1 })).bytes)).toBe("keep me");
		const [entry] = (await client.space.ls()).items;
		expect(entry).toMatchObject({ deleted: true, path: PATH });
	});

	it("rm of an unknown path is SpaceEntryNotFoundError", async () => {
		const { client } = await seeded(PATH, "x");
		await expect(client.space.rm("missing.md")).rejects.toBeInstanceOf(SpaceEntryNotFoundError);
	});

	it("restore writes an old version again as the newest, over the same blob", async () => {
		const { client, server } = await seeded(PATH, "old", "new");
		const result = await client.space.restore(PATH, 1, { note: "back" });
		expect(result.n).toBe(3);
		expect(textOf((await client.space.get(PATH)).bytes)).toBe("old");
		const rows = server.entries.values().next().value ?? [];
		expect(rows[2]?.blob_id).toBe(rows[0]?.blob_id);
		expect(client.sealed.at(-1)).toMatchObject({ kind: "restore", n: 3, note: "back" });
	});

	it("restore refuses a version that does not exist or holds no content", async () => {
		const { client } = await seeded(PATH, "a");
		await client.space.rm(PATH);
		await expect(client.space.restore(PATH, 9)).rejects.toMatchObject({ reason: "no_such_version" });
		await expect(client.space.restore(PATH, 2)).rejects.toMatchObject({ reason: "deleted" });
	});

	it("purge previews without writing, then destroys every version", async () => {
		const { client, server } = await seeded(PATH, "a", "b");
		const before = putCount(server);
		expect((await client.space.previewPurge(PATH)).versions_purged).toBe(2);
		expect(putCount(server)).toBe(before);
		const outcome = await client.space.purge(PATH);
		expect(outcome).toMatchObject({ n: 3, purged: { versions_purged: 2 } });
		await expect(client.space.get(PATH, { version: 1 })).rejects.toBeInstanceOf(SpaceVersionUnavailableError);
		expect(client.sealed.at(-1)?.kind).toBe("purge");
	});

	it("prune drops old content and the history still verifies", async () => {
		const { client } = await seeded(PATH, "a", "b", "c");
		expect((await client.space.prune({ path: PATH, keep: 1 })).versions_pruned).toBe(2);
		await expect(client.space.get(PATH, { version: 1 })).rejects.toMatchObject({ reason: "no_content" });
		expect(textOf((await client.space.get(PATH)).bytes)).toBe("c");
		expect((await client.space.log(PATH)).alarm).toBeNull();
	});

	it("usage and changes pass through the server's answers", async () => {
		const { client } = await seeded(PATH, "a", "b");
		expect((await client.space.usage()).entries[0]?.versions).toHaveLength(2);
		expect((await client.space.changes()).items.map((change) => change.n)).toEqual([1, 2]);
	});
});

describe("openSpace verbs: preconditions and the one retry", () => {
	it("chains each write from the head and creates only when the entry is new", async () => {
		const { server } = await seeded(PATH, "a", "b");
		const [first, second] = server.entries.get([...server.entries.keys()][0] as string) ?? [];
		expect(first?.prev_version_hash).toBeNull();
		expect(second?.prev_version_hash).toBe(first?.version_hash);
	});

	it("ifVersion 0 creates, and a second create over the entry conflicts", async () => {
		const server = new FakeSpaceServer();
		const { space } = clientOf(server);
		await space.create();
		await space.put(PATH, bytesOf("a"), { ifVersion: 0 });
		await expect(space.put(PATH, bytesOf("b"), { ifVersion: 0 })).rejects.toBeInstanceOf(VersionConflictError);
	});

	it("retries once on stale_epoch, rotation_required and version_conflict without an ifVersion", async () => {
		for (const body of [
			{ error: "stale_epoch", current_epoch: 0 },
			{ error: "rotation_required", current_epoch: 0 },
			{ error: "version_conflict", current_n: 1, current_version_hash: "x" },
		]) {
			const { client, server } = await seeded(PATH, "a");
			server.refusals.push({ status: 409, body });
			const before = putCount(server);
			expect((await client.space.put(PATH, bytesOf("b"))).n).toBe(2);
			expect(putCount(server) - before).toBe(2);
		}
	});

	it("retries once, not twice", async () => {
		const { client, server } = await seeded(PATH, "a");
		server.refusals.push({ status: 409, body: { error: "stale_epoch", current_epoch: 0 } });
		server.refusals.push({ status: 409, body: { error: "stale_epoch", current_epoch: 0 } });
		const before = putCount(server);
		await expect(client.space.put(PATH, bytesOf("b"))).rejects.toBeInstanceOf(StaleEpochError);
		expect(putCount(server) - before).toBe(2);
	});

	it("never retries a call that named the version it was based on", async () => {
		const { client, server } = await seeded(PATH, "a");
		const cases = [
			[{ error: "stale_epoch", current_epoch: 0 }, StaleEpochError],
			[{ error: "rotation_required", current_epoch: 0 }, RotationRequiredError],
		] as const;
		for (const [body, type] of cases) {
			server.refusals.push({ status: 409, body });
			const before = putCount(server);
			await expect(client.space.put(PATH, bytesOf("b"), { ifVersion: 1 })).rejects.toBeInstanceOf(type);
			expect(putCount(server) - before).toBe(1);
		}
	});

	it("rotates when the server says so and writes under the new epoch, old versions still readable", async () => {
		const { client, server } = await seeded(PATH, "before");
		server.rotationDue = true;
		await client.space.put(PATH, bytesOf("after"));
		expect(server.newestEpoch).toBe(1);
		const rows = [...server.entries.values()][0] ?? [];
		expect(rows.map((row) => row.key_epoch)).toEqual([0, 1]);
		expect(textOf((await client.space.get(PATH, { version: 1 })).bytes)).toBe("before");
		expect(textOf((await client.space.get(PATH)).bytes)).toBe("after");
	});
});

describe("openSpace verbs: the notice", () => {
	it("seals one notice per write naming the version and its kind, never the path", async () => {
		const { client, server } = await seeded(PATH, "a", "b");
		await client.space.rm(PATH);
		expect(client.sealed.map((notice) => [notice.kind, notice.n])).toEqual([
			["write", 1],
			["write", 2],
			["delete", 3],
		]);
		const rows = [...server.entries.values()][0] ?? [];
		for (const [i, notice] of client.sealed.entries()) {
			expect(notice.version_hash).toBe(rows[i]?.version_hash);
			expect(JSON.stringify(notice)).not.toContain("plan");
		}
		expect(server.notices).toHaveLength(3);
	});
});

describe("listing verdict names", () => {
	it("keeps `statuses` on the verdict and `prevVersionHash` on the link", () => {
		const verdict = verifyListing({ spaceId: "6f2c1b4e-9a3d-4c58-8b1e-2d7f5a9c0e11", pathTag: "A".repeat(43), rows: [], keyOf: () => undefined });
		expect(Object.keys(verdict).sort()).toEqual(["alarm", "currentN", "statuses"]);
		expect(nextLink([])).toEqual({ n: 1, prevVersionHash: null });
	});
});
