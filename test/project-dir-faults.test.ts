// What one look at a project `.rine` means for the filesystem: a single `realpath` of the
// candidate, and no file read through the link, which a swap could redirect. The races file
// swaps real links around the look; rine-sdk's tests/test_project_dir_faults.py is the twin.
import * as fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { checkProjectDir } from "../src/project-dir-check.js";
import { resolveConfigDir } from "../src/config-dir.js";
import { FIXTURE, type Op, apply, at, runFrom, useVectorHome } from "./project-dir-ops.js";

useVectorHome();

const BOUND = FIXTURE.races[0] as { setup: Op[]; cwd: string };

function bound(): string {
	for (const op of BOUND.setup) apply(op);
	runFrom(BOUND.cwd);
	return at(`${BOUND.cwd}/.rine`);
}

describe("the one look at a project .rine", () => {
	it("test_checkProjectDir_when_it_accepts_a_link_then_it_resolves_the_candidate_exactly_once", () => {
		const candidate = bound();
		const realpath = vi.spyOn(fs, "realpathSync");

		const checked = checkProjectDir(candidate);

		expect(typeof checked).toBe("string");
		expect(realpath.mock.calls.filter(([path]) => path === candidate)).toHaveLength(1);
	});

	it("test_resolveConfigDir_when_it_accepts_a_link_then_no_file_is_read_through_the_link", () => {
		const candidate = bound();
		const touched: string[] = [];
		for (const name of ["lstatSync", "statSync", "openSync", "readFileSync"] as const) {
			const real = fs[name] as (...args: unknown[]) => unknown;
			vi.spyOn(fs, name).mockImplementation(((path: unknown, ...rest: unknown[]) => {
				touched.push(String(path));
				return real(path, ...rest);
			}) as never);
		}

		expect(resolveConfigDir().source).toBe("project");

		expect(touched.filter((path) => path.startsWith(`${candidate}/`) && !path.endsWith("/profiles.json"))).toEqual([]);
	});
});
