// Replays the shared project-dir adoption vectors; rine-sdk's
// tests/test_project_dir_vectors.py replays the same file. The `races` section
// is replayed by project-dir-races.test.ts. `refusal_text` is the one table of sentences both stacks read.
import * as fs from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readBoundDirs } from "../src/bound-dirs.js";
import { resolveConfigDir } from "../src/config-dir.js";
import { IDENTITY_FILE } from "../src/identity-record.js";
import { describeProjectDirIdentity, projectDirIdentity } from "../src/project-dir-identity.js";
import { ProjectDirRefusalCode, refusalText } from "../src/project-dir-refusal.js";
import { FIXTURE, type Op, type Outcome, apply, at, expectResolution, runFrom, sentenceOf, useVectorHome, vectorHome } from "./project-dir-ops.js";

interface Vector {
	name: string;
	setup: Op[];
	cwd: string;
	uid?: "other";
	env?: Record<string, string>;
	not_as_root?: boolean;
	expect: Outcome & { bound?: string[] };
}
interface Notice {
	name: string;
	handle: string;
	agent_id?: string;
	org_id?: string;
	profiles_nested?: number;
	expect: string;
}

const { vectors, notices } = FIXTURE as { vectors: Vector[]; notices: Notice[] };

useVectorHome();

describe("shared project-dir adoption vectors", () => {
	it.for(vectors)("$name", (vector, { skip }) => {
		if (vector.not_as_root === true && process.getuid?.() === 0) skip("a superuser cannot make this vector fail");
		for (const op of vector.setup) apply(op);
		runFrom(vector.cwd, vector.uid);
		for (const [name, value] of Object.entries(vector.env ?? {})) vi.stubEnv(name, value);

		expectResolution(resolveConfigDir, vector.expect);
		if (vector.expect.bound !== undefined) {
			expect(Object.keys(readBoundDirs()).map((key) => relative(vectorHome(), key))).toEqual(vector.expect.bound);
		}
	});
});

describe("shared refusal-notice vectors", () => {
	it.each(notices.map((n) => [n.name, n] as const))("%s", (_name, notice) => {
		const dir = at("work/.rine");
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		const identity = { home: dir, created_at: "2026-11-21T00:00:00Z", handle: notice.handle };
		fs.writeFileSync(join(dir, IDENTITY_FILE), JSON.stringify(identity));
		const profile = { agent_id: notice.agent_id, org_id: notice.org_id };
		const profiles =
			notice.profiles_nested === undefined ? JSON.stringify({ default: profile }) : "[".repeat(notice.profiles_nested);
		fs.writeFileSync(join(dir, "profiles.json"), profiles);

		expect(describeProjectDirIdentity(projectDirIdentity(dir))).toBe(notice.expect);
	});
});

describe("shared refusal sentences", () => {
	it("test_refusalText_when_asked_for_every_code_then_the_sentences_equal_the_vectors_table", () => {
		const table = FIXTURE.refusal_text as Record<string, string>;
		const codes = Object.values(ProjectDirRefusalCode);

		expect(Object.keys(table).sort()).toEqual([...codes].sort());
		for (const code of codes) {
			const said =
				code === ProjectDirRefusalCode.PinMismatch
					? refusalText(code, { boundTo: "alpha", linksTo: "beta" })
					: refusalText(code);
			expect(said).toBe(sentenceOf(code).replace("{bound_to}", "alpha").replace("{links_to}", "beta"));
		}
	});
});
