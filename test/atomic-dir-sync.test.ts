// writeAtomic puts a file in place with a rename; the rename is only durable once
// the directory that holds it is on disk too. That second fsync is opt-in: the stores
// that hold an authored secret ask for it, the shared writers do not pay it.

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const opened = new Map<number, string>();
const synced: string[] = [];

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const wrapped = {
		...real,
		openSync: (path: fs.PathLike, ...rest: unknown[]) => {
			const fd = (real.openSync as (...a: unknown[]) => number)(path, ...rest);
			opened.set(fd, String(path));
			return fd;
		},
		fsyncSync: (fd: number) => {
			synced.push(opened.get(fd) ?? "?");
			return real.fsyncSync(fd);
		},
	};
	return { ...wrapped, default: wrapped };
});

import { writeAtomic } from "../src/config.js";

describe("writeAtomic", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(join(tmpdir(), "rine-dir-sync-"));
		opened.clear();
		synced.length = 0;
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("test_writeAtomic_whenDurableEntryIsAsked_syncsTheContainingDirectory", () => {
		writeAtomic(join(dir, "k"), "v", { durableEntry: true });
		expect(synced).toContain(dir);
		expect(fs.readFileSync(join(dir, "k"), "utf8")).toBe("v");
	});

	it("test_writeAtomic_byDefault_syncsTheFileButNotTheDirectory", () => {
		writeAtomic(join(dir, "k"), "v");
		expect(synced.length).toBeGreaterThan(0);
		expect(synced).not.toContain(dir);
	});
});
