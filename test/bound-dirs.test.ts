import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetBoundDir, recordBoundDir } from "../src/bound-dirs-write.js";
import { BoundDirsError, boundDirsPath, readBoundDirs } from "../src/bound-dirs.js";

let home: string;

beforeEach(() => {
	home = join(fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "rine-bound-dirs-"))), "home");
	fs.mkdirSync(join(home, "work"), { recursive: true });
	vi.stubEnv("HOME", home);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.chmodSync(join(home, "work"), 0o700);
	fs.rmSync(join(home, ".."), { recursive: true, force: true });
});

/** `<home>/<at>/.rine`, linked to the store entry `entry`. */
function linkAt(at: string, entry = "alpha"): string {
	const store = join(home, ".config", "rine-ids", entry);
	fs.mkdirSync(store, { recursive: true, mode: 0o700 });
	fs.mkdirSync(join(home, at), { recursive: true });
	const link = join(home, at, ".rine");
	fs.symlinkSync(store, link);
	return link;
}

describe("bound-dirs.json", () => {
	it("test_record_when_a_link_is_bound_then_the_registry_is_0600_keys_its_real_location_and_names_its_store_entry", () => {
		const link = linkAt("work");
		fs.symlinkSync(join(home, "work"), join(home, "alias"));

		recordBoundDir(join(home, "alias", ".rine"));

		const stat = fs.lstatSync(link, { bigint: true });
		expect(fs.statSync(boundDirsPath()).mode & 0o777).toBe(0o600);
		// The literal format the Python reader (rine._bound_dirs) parses.
		expect(JSON.parse(fs.readFileSync(boundDirsPath(), "utf8"))).toEqual({
			dirs: { [link]: { dev: stat.dev.toString(), ino: stat.ino.toString(), store_entry: "alpha" } },
		});
	});

	it("test_record_when_the_rine_is_a_real_folder_then_it_refuses", () => {
		const dir = join(home, "work", ".rine");
		fs.mkdirSync(dir, { mode: 0o700 });

		expect(() => recordBoundDir(dir)).toThrow(/is a folder, not a link into the identity store/);
		expect(fs.existsSync(boundDirsPath())).toBe(false);
	});

	it("test_record_when_a_link_points_outside_the_store_then_it_refuses", () => {
		const elsewhere = join(home, "other", ".rine");
		fs.mkdirSync(elsewhere, { recursive: true });
		const link = join(home, "work", ".rine");
		fs.symlinkSync(elsewhere, link);

		expect(() => recordBoundDir(link)).toThrow(/outside the identity store/);
		expect(fs.existsSync(boundDirsPath())).toBe(false);
	});

	it("test_forget_when_a_link_is_unbound_then_only_its_entry_goes", () => {
		const kept = linkAt("kept");
		const gone = linkAt("work");
		recordBoundDir(kept);
		recordBoundDir(gone);

		fs.unlinkSync(gone);
		forgetBoundDir(gone);

		expect(Object.keys(readBoundDirs())).toEqual([kept]);
	});

	it("test_record_when_a_bound_path_cannot_be_looked_at_then_its_entry_is_kept", () => {
		const hidden = linkAt("work");
		recordBoundDir(hidden);
		fs.chmodSync(join(home, "work"), 0o000);

		recordBoundDir(linkAt("other"));

		fs.chmodSync(join(home, "work"), 0o700);
		expect(Object.keys(readBoundDirs()).sort()).toEqual([join(home, "other", ".rine"), hidden]);
	});

	it("test_record_when_a_bound_link_is_gone_then_its_entry_is_pruned", () => {
		const gone = linkAt("work");
		recordBoundDir(gone);
		fs.unlinkSync(gone);

		recordBoundDir(linkAt("other"));

		expect(Object.keys(readBoundDirs())).toEqual([join(home, "other", ".rine")]);
	});

	it("test_record_when_the_registry_is_corrupt_then_it_refuses_instead_of_overwriting", () => {
		fs.mkdirSync(join(home, ".config", "rine"), { recursive: true });
		fs.writeFileSync(boundDirsPath(), "not json", { mode: 0o600 });

		expect(() => recordBoundDir(linkAt("work"))).toThrow(BoundDirsError);
		expect(fs.readFileSync(boundDirsPath(), "utf8")).toBe("not json");
	});
});

const viteNode = join(dirname(createRequire(import.meta.url).resolve("vite-node/package.json")), "vite-node.mjs");
const writerPath = fileURLToPath(new URL("./fixtures/bound-dir-writer-worker.ts", import.meta.url));

/** A worker process that records `links` once it reads a line on stdin; resolves to its exit code. */
function startWriter(links: string[]): { ready: Promise<void>; go: () => void; done: Promise<number> } {
	const child = spawn(process.execPath, [viteNode, writerPath, ...links], { env: { ...process.env, HOME: home } });
	let stderr = "";
	child.stderr.on("data", (d) => (stderr += d));
	const ready = new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
	const done = new Promise<number>((resolve) =>
		child.on("close", (code) => {
			if (code !== 0) process.stderr.write(stderr);
			resolve(code ?? -1);
		}),
	);
	return { ready, go: () => child.stdin.end("go\n"), done };
}

describe("bound-dirs.json across processes", () => {
	it("test_record_when_processes_race_then_every_binding_is_kept", async () => {
		const links = Array.from({ length: 4 }, (_, w) =>
			Array.from({ length: 15 }, (_, i) => linkAt(`w${w}/p${i}`, `project.w${w}-${i}`)),
		);
		const writers = links.map(startWriter);
		await Promise.all(writers.map((w) => w.ready));
		for (const w of writers) w.go();

		expect(await Promise.all(writers.map((w) => w.done))).toEqual([0, 0, 0, 0]);
		expect(Object.keys(readBoundDirs()).sort()).toEqual(links.flat().sort());
	}, 60_000);
});
