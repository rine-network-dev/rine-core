// Replays the `races` section of the shared project-dir vectors; rine-sdk's
// tests/test_project_dir_vectors.py replays the same section. Each vector's `race` ops are
// real filesystem work, run once either as the walk's one look at the `.rine` begins
// (`before_look`) or right after it (`after_look`, before the first file is read). A link
// swapped after the look changes nothing the check decided from; one gone before it is no candidate.
import { describe, it } from "vitest";
import { resolveConfigDir } from "../src/config-dir.js";
import { FIXTURE, type Op, type Outcome, apply, at, expectResolution, injectAt, runFrom, useVectorHome } from "./project-dir-ops.js";

interface Race {
	name: string;
	when: "before_look" | "after_look";
	setup: Op[];
	cwd: string;
	race: Op[];
	expect: Outcome;
}

const { races } = FIXTURE as { races: Race[] };

useVectorHome();

describe("shared project-dir race vectors", () => {
	it.each(races.map((r) => [r.name, r] as const))("%s", (_name, vector) => {
		for (const op of vector.setup) apply(op);
		runFrom(vector.cwd);
		injectAt(vector.when, `${at(vector.cwd)}/.rine`, vector.race);

		expectResolution(resolveConfigDir, vector.expect);
	});
});
