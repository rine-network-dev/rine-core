import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ConfigDirSpaceState,
	MemorySpaceState,
	SpaceStateError,
	type SpaceStateStore,
} from "../src/spaces/index.js";

const TAG = "A".repeat(43);
const RING = { path_key: "a".repeat(43), epochs: [{ epoch: 0, key: "b".repeat(43) }] };

describe.each<[string, () => SpaceStateStore]>([
	["memory", () => new MemorySpaceState()],
	["config dir", () => new ConfigDirSpaceState(dir)],
])("%s space state", (_name, make) => {
	it("reads nothing for a space it has not seen", () => {
		const state = make();
		expect(state.highWater("s1", TAG)).toBeUndefined();
		expect(state.ring("s1")).toBeUndefined();
	});

	it("never lowers a high-water mark, and keeps the earlier hash on a tie", () => {
		const state = make();
		state.recordHighWater("s1", TAG, { n: 3, version_hash: "h3" });
		state.recordHighWater("s1", TAG, { n: 2, version_hash: "h2" });
		state.recordHighWater("s1", TAG, { n: 3, version_hash: "other" });
		expect(state.highWater("s1", TAG)).toEqual({ n: 3, version_hash: "h3" });
		state.recordHighWater("s1", TAG, { n: 4, version_hash: "h4" });
		expect(state.highWater("s1", TAG)).toEqual({ n: 4, version_hash: "h4" });
	});

	it("keeps each space and path apart", () => {
		const state = make();
		state.recordHighWater("s1", TAG, { n: 5, version_hash: "x" });
		expect(state.highWater("s2", TAG)).toBeUndefined();
		expect(state.highWater("s1", "B".repeat(43))).toBeUndefined();
	});

	it("keeps notices apart from the marks, one per version and author, the first one sent", () => {
		const state = make();
		state.recordNotice("s1", TAG, { n: 4, version_hash: "h4", author_kid: "kid-a" });
		state.recordNotice("s1", TAG, { n: 4, version_hash: "other", author_kid: "kid-a" });
		state.recordNotice("s1", TAG, { n: 4, version_hash: "h4b", author_kid: "kid-b" });
		state.recordNotice("s1", TAG, { n: 2, version_hash: "h2", author_kid: "kid-a" });
		expect(state.notices("s1", TAG)).toEqual([
			{ n: 2, version_hash: "h2", author_kid: "kid-a" },
			{ n: 4, version_hash: "h4", author_kid: "kid-a" },
			{ n: 4, version_hash: "h4b", author_kid: "kid-b" },
		]);
		expect(state.highWater("s1", TAG)).toBeUndefined();
		expect(state.notices("s2", TAG)).toEqual([]);
	});

	it("keeps the sixteen lowest versions of an entry", () => {
		const state = make();
		for (let n = 20; n >= 1; n -= 1) state.recordNotice("s1", TAG, { n, version_hash: `h${n}`, author_kid: "kid-a" });
		expect(state.notices("s1", TAG).map((notice) => notice.n)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
	});

	it("drops a notice only when all three fields match", () => {
		const state = make();
		state.recordNotice("s1", TAG, { n: 2, version_hash: "h2", author_kid: "kid-a" });
		state.recordNotice("s1", TAG, { n: 3, version_hash: "h3", author_kid: "kid-a" });
		state.dropNotices("s1", TAG, [
			{ n: 2, version_hash: "other", author_kid: "kid-a" },
			{ n: 3, version_hash: "h3", author_kid: "kid-a" },
		]);
		expect(state.notices("s1", TAG)).toEqual([{ n: 2, version_hash: "h2", author_kid: "kid-a" }]);
		state.dropNotices("s1", TAG, [{ n: 2, version_hash: "h2", author_kid: "kid-a" }]);
		expect(state.notices("s1", TAG)).toEqual([]);
	});

	it("round-trips a ring without touching the marks", () => {
		const state = make();
		state.recordHighWater("s1", TAG, { n: 1, version_hash: "h1" });
		state.storeRing("s1", RING);
		expect(state.ring("s1")).toEqual(RING);
		expect(state.highWater("s1", TAG)).toEqual({ n: 1, version_hash: "h1" });
	});
});

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "rine-space-state-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("config dir space state", () => {
	it("persists across instances in the file layout the other SDKs share", () => {
		new ConfigDirSpaceState(dir).recordHighWater("s1", TAG, { n: 2, version_hash: "h2" });
		new ConfigDirSpaceState(dir).storeRing("s1", RING);
		expect(JSON.parse(readFileSync(join(dir, "spaces", "s1.json"), "utf8"))).toEqual({
			v: 1,
			high_water: { [TAG]: { n: 2, version_hash: "h2" } },
			ring: RING,
		});
		expect(new ConfigDirSpaceState(dir).highWater("s1", TAG)).toEqual({ n: 2, version_hash: "h2" });
	});

	it("writes notices in an optional key and drops the key once none is left", () => {
		const notice = { n: 2, version_hash: "h2", author_kid: "kid-a" };
		new ConfigDirSpaceState(dir).recordNotice("s1", TAG, notice);
		const read = () => JSON.parse(readFileSync(join(dir, "spaces", "s1.json"), "utf8"));
		expect(read().notices).toEqual({ [TAG]: [notice] });
		new ConfigDirSpaceState(dir).dropNotices("s1", TAG, [notice]);
		expect(read()).not.toHaveProperty("notices");
	});

	it("reads a file written without notices as holding none", () => {
		mkdirSync(join(dir, "spaces"));
		writeFileSync(join(dir, "spaces", "s1.json"), JSON.stringify({ v: 1, high_water: {}, ring: null }));
		expect(new ConfigDirSpaceState(dir).notices("s1", TAG)).toEqual([]);
	});

	it.each([
		"{not json",
		"[]",
		'{"v":1,"high_water":{"t":{"n":-1,"version_hash":"h"}},"ring":null}',
		'{"v":1,"high_water":{},"notices":[],"ring":null}',
		'{"v":1,"high_water":{},"notices":{"t":{"n":1}},"ring":null}',
		'{"v":1,"high_water":{},"notices":{"t":[{"n":1,"version_hash":"h"}]},"ring":null}',
	])(
		"fails closed on an unreadable file: %s",
		(content) => {
			mkdirSync(join(dir, "spaces"));
			writeFileSync(join(dir, "spaces", "s1.json"), content);
			const state = new ConfigDirSpaceState(dir);
			expect(() => state.highWater("s1", TAG)).toThrow(SpaceStateError);
			expect(() => state.recordHighWater("s1", TAG, { n: 1, version_hash: "h" })).toThrow(SpaceStateError);
			expect(readFileSync(join(dir, "spaces", "s1.json"), "utf8")).toBe(content);
		},
	);

	it.each(["", "../escape", "a/b", "a.json", "x".repeat(129)])("refuses the space id %j", (id) => {
		expect(() => new ConfigDirSpaceState(dir).highWater(id, TAG)).toThrow(SpaceStateError);
	});
});
