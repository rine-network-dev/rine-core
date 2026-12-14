import * as fs from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	AttachPathRefusal,
	AttachPathRefusedError,
	attachRoots,
	readAttachFile,
	resolveAttachPath,
} from "../src/files/index.js";
import {
	type FixtureEntry,
	type Templated,
	build,
	fill,
	loadVector,
	place,
	remove,
	scratchDir,
} from "./files-local-support.js";

type Expect =
	| { ok: true; path?: string; size?: number; content?: string }
	| { ok: false; reason: string };
interface ResolveCase {
	name: string;
	cwd: string;
	roots: string[];
	/** Roots named in RINE_ATTACH_ROOTS. */
	explicit_roots?: string[];
	/** The home folder, relative to the scratch dir; none when absent. */
	home?: string;
	deny_dirs?: string[];
	input: Templated;
	expect: Expect;
}
type SwapOp =
	| { op: "remove"; path: string }
	| { op: "rename"; from: string; to: string }
	| { op: "symlink"; path: string; target: string }
	| { op: "write" | "append"; path: string; content: string }
	| { op: "hardlink"; path: string; target: string }
	| { op: "fifo"; path: string };

const resolverVectors = loadVector<{ fixture: FixtureEntry[]; cases: ResolveCase[] }>("attach-path.json");
const rootVectors = loadVector<{
	cases: { name: string; cwd: string; env: string[] | null; expect: string[] }[];
}>("attach-roots.json");
const swapVectors = loadVector<{
	cases: {
		name: string;
		fixture: FixtureEntry[];
		cwd: string;
		input: string;
		swap: SwapOp[];
		expect: Expect;
	}[];
}>("toctou.json");

function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof AttachPathRefusedError) return error.reason;
		throw error;
	}
	throw new Error("expected an AttachPathRefusedError");
}

describe("resolveAttachPath vectors", () => {
	let tmp: string;
	beforeAll(() => {
		tmp = scratchDir();
		build(tmp, resolverVectors.fixture);
	});
	afterAll(() => remove(tmp));

	it.each(resolverVectors.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
		const options = {
			cwd: join(tmp, c.cwd),
			roots: c.roots.map((root) => join(tmp, root)),
			denyDirs: (c.deny_dirs ?? []).map((dir) => join(tmp, dir)),
			explicitRoots: (c.explicit_roots ?? []).map((root) => join(tmp, root)),
			home: join(tmp, c.home ?? "no-home"),
		};
		const input = fill(c.input, tmp);
		if (c.expect.ok) {
			const resolved = resolveAttachPath(input, options);
			expect(resolved.path).toBe(join(tmp, c.expect.path as string));
			expect(resolved.size).toBe(c.expect.size);
		} else {
			expect(refusal(() => resolveAttachPath(input, options))).toBe(c.expect.reason);
		}
	});
});

describe("attachRoots vectors", () => {
	it.each(rootVectors.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
		const tmp = "/rine-vector-root";
		const env =
			c.env === null ? {} : { RINE_ATTACH_ROOTS: c.env.map((entry) => entry.replaceAll("{tmp}", tmp)).join(delimiter) };
		const roots = attachRoots(c.cwd.replaceAll("{tmp}", tmp), env);
		expect(roots).toEqual(c.expect.map((entry) => entry.replaceAll("{tmp}", tmp)));
	});
});

describe("config dir resolution", () => {
	it("refuses when the config dir cannot be worked out", () => {
		const tmp = scratchDir();
		const saved = process.env.RINE_CONFIG_DIR;
		try {
			build(tmp, [
				{ path: "cfg/credentials.json", type: "file", content: "{}" },
				{ path: "work/a.txt", type: "file" },
			]);
			process.env.RINE_CONFIG_DIR = join(tmp, "cfg");
			const options = { cwd: join(tmp, "work"), roots: [join(tmp, "work")] };
			expect(refusal(() => resolveAttachPath("a.txt", options))).toBe(
				AttachPathRefusal.ConfigDirUnresolved,
			);
		} finally {
			if (saved === undefined) Reflect.deleteProperty(process.env, "RINE_CONFIG_DIR");
			else process.env.RINE_CONFIG_DIR = saved;
			remove(tmp);
		}
	});

	it("denies the resolved config dir by default", () => {
		const tmp = scratchDir();
		const saved = process.env.RINE_CONFIG_DIR;
		try {
			build(tmp, [
				{ path: "work/cfg/profiles.json", type: "file", content: "{}" },
				{ path: "work/a.txt", type: "file" },
			]);
			process.env.RINE_CONFIG_DIR = join(tmp, "work", "cfg");
			const options = { cwd: join(tmp, "work"), roots: [join(tmp, "work")] };
			expect(refusal(() => resolveAttachPath("cfg/profiles.json", options))).toBe(
				AttachPathRefusal.ConfigDir,
			);
			expect(resolveAttachPath("a.txt", options).path).toBe(join(tmp, "work", "a.txt"));
		} finally {
			if (saved === undefined) Reflect.deleteProperty(process.env, "RINE_CONFIG_DIR");
			else process.env.RINE_CONFIG_DIR = saved;
			remove(tmp);
		}
	});

	it("denies the owner dir named by RINE_OWNER_DIR", () => {
		const tmp = scratchDir();
		const saved = { config: process.env.RINE_CONFIG_DIR, owner: process.env.RINE_OWNER_DIR };
		try {
			build(tmp, [
				{ path: "work/owner/recovery-phrase.txt", type: "file", content: "words" },
				{ path: "work/a.txt", type: "file" },
			]);
			process.env.RINE_CONFIG_DIR = join(tmp, "cfg");
			process.env.RINE_OWNER_DIR = join(tmp, "work", "owner");
			const options = { cwd: join(tmp, "work"), roots: [join(tmp, "work")] };
			expect(refusal(() => resolveAttachPath("owner/recovery-phrase.txt", options))).toBe(
				AttachPathRefusal.ConfigDir,
			);
			expect(resolveAttachPath("a.txt", options).path).toBe(join(tmp, "work", "a.txt"));
		} finally {
			for (const [name, value] of [
				["RINE_CONFIG_DIR", saved.config],
				["RINE_OWNER_DIR", saved.owner],
			] as const) {
				if (value === undefined) Reflect.deleteProperty(process.env, name);
				else process.env[name] = value;
			}
			remove(tmp);
		}
	});
});

function swap(tmp: string, ops: readonly SwapOp[]): void {
	for (const op of ops) {
		if (op.op === "remove") fs.rmSync(join(tmp, op.path));
		else if (op.op === "rename") fs.renameSync(join(tmp, op.from), join(tmp, op.to));
		else if (op.op === "append") fs.appendFileSync(join(tmp, op.path), op.content);
		else if (op.op === "write") place(tmp, { path: op.path, type: "file", content: op.content });
		else if (op.op === "symlink") place(tmp, { path: op.path, type: "symlink", target: op.target });
		else if (op.op === "hardlink") place(tmp, { path: op.path, type: "hardlink", target: op.target });
		else place(tmp, { path: op.path, type: "fifo" });
	}
}

describe("readAttachFile after a swap (TOCTOU) vectors", () => {
	it.each(swapVectors.cases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
		const tmp = scratchDir();
		try {
			build(tmp, c.fixture);
			const resolved = resolveAttachPath(c.input, { cwd: join(tmp, c.cwd), roots: [join(tmp, c.cwd)], denyDirs: [] });
			swap(tmp, c.swap.map((op) => JSON.parse(JSON.stringify(op).replaceAll("{tmp}", tmp)) as SwapOp));
			if (c.expect.ok) {
				expect(Buffer.from(await readAttachFile(resolved)).toString()).toBe(c.expect.content);
			} else {
				await expect(readAttachFile(resolved)).rejects.toMatchObject({ reason: c.expect.reason });
			}
		} finally {
			remove(tmp);
		}
	});
});
