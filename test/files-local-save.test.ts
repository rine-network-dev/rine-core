import * as fs from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	SaveDirChooser,
	SaveRefusal,
	SaveRefusedError,
	saveAttachmentFile,
} from "../src/files/index.js";
import { MAX_SAVE_ATTEMPTS } from "../src/files/save-rules.js";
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

interface Slot {
	message_short: string;
	index: number;
}
type Step =
	| {
			op: "save";
			dir?: string;
			options?: {
				cap_bytes?: number | null;
				deny_dirs?: string[];
				chosen_by?: SaveDirChooser;
				default_dir?: string;
				roots?: string[];
				explicit_roots?: string[];
				home?: string;
			};
			slot: Slot;
			name: Templated;
			content: string;
			expect: { ok: true; file: string; created: boolean } | { ok: false; reason: string };
	  }
	| { op: "plant"; entry: FixtureEntry }
	| { op: "check"; path: string; content?: string; mode?: string };

const vectors = loadVector<{ scenarios: { name: string; fixture: FixtureEntry[]; steps: Step[] }[] }>(
	"save-files.json",
);

function runSave(tmp: string, step: Extract<Step, { op: "save" }>) {
	const dir = join(tmp, step.dir ?? "save");
	const options = step.options ?? {};
	const cap = options.cap_bytes;
	return saveAttachmentFile(
		dir,
		{ messageShort: step.slot.message_short, index: step.slot.index },
		fill(step.name, tmp),
		Buffer.from(step.content),
		{
			...(cap === undefined ? {} : { localCapBytes: cap }),
			denyDirs: (options.deny_dirs ?? []).map((d) => join(tmp, d)),
			dirPolicy: {
				chosenBy: options.chosen_by ?? SaveDirChooser.Agent,
				defaultDir: join(tmp, options.default_dir ?? "save"),
				roots: (options.roots ?? []).map((root) => join(tmp, root)),
				explicitRoots: (options.explicit_roots ?? []).map((root) => join(tmp, root)),
				home: join(tmp, options.home ?? "no-home"),
			},
		},
	);
}

function check(tmp: string, step: Extract<Step, { op: "check" }>): void {
	const path = join(tmp, step.path);
	if (step.mode === "absent") {
		expect(fs.existsSync(path) || isLink(path)).toBe(false);
		return;
	}
	if (step.content !== undefined) expect(fs.readFileSync(path, "utf8")).toBe(step.content);
	if (step.mode !== undefined) expect((fs.statSync(path).mode & 0o777).toString(8).padStart(4, "0")).toBe(step.mode);
}

function isLink(path: string): boolean {
	try {
		return fs.lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

describe("saveAttachmentFile vectors", () => {
	it.each(vectors.scenarios.map((s) => [s.name, s] as const))("%s", async (_name, scenario) => {
		const tmp = scratchDir();
		try {
			build(tmp, scenario.fixture);
			for (const step of scenario.steps) {
				if (step.op === "plant") place(tmp, step.entry);
				else if (step.op === "check") check(tmp, step);
				else if (step.expect.ok) {
					const saved = await runSave(tmp, step);
					expect(saved.path).toBe(join(fs.realpathSync(tmp), step.dir ?? "save", step.expect.file));
					expect(saved.created).toBe(step.expect.created);
				} else {
					await expect(runSave(tmp, step)).rejects.toMatchObject({ reason: step.expect.reason });
				}
			}
		} finally {
			remove(tmp);
		}
	});
});

describe("saveAttachmentFile", () => {
	const userChoice = { chosenBy: SaveDirChooser.User };
	const slot = { messageShort: "abcdef12", index: 0 };

	it("never gives the file an exec bit whatever the umask", async () => {
		const tmp = scratchDir();
		const before = process.umask(0);
		try {
			const saved = await saveAttachmentFile(join(tmp, "d"), slot, "tool.sh", Buffer.from("#!/bin/sh"), { denyDirs: [], dirPolicy: userChoice });
			expect(fs.statSync(saved.path).mode & 0o777).toBe(0o600);
		} finally {
			process.umask(before);
			remove(tmp);
		}
	});

	it("gives up with no_free_name when every numbered variant is taken", async () => {
		const tmp = scratchDir();
		try {
			const dir = join(tmp, "d");
			fs.mkdirSync(dir);
			fs.writeFileSync(join(dir, "abcdef12-0-a.txt"), "x");
			for (let n = 2; n <= MAX_SAVE_ATTEMPTS; n++) fs.writeFileSync(join(dir, `abcdef12-0-a-${n}.txt`), "x");
			const error = await saveAttachmentFile(dir, slot, "a.txt", Buffer.from("y"), { denyDirs: [], dirPolicy: userChoice }).catch(
				(e: unknown) => e,
			);
			expect(error).toBeInstanceOf(SaveRefusedError);
			expect((error as SaveRefusedError).reason).toBe(SaveRefusal.NoFreeName);
		} finally {
			remove(tmp);
		}
	});
});
