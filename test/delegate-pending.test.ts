import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	loadPendingDelegateSeed,
	savePendingDelegateSeed,
} from "../src/delegate-files.js";

describe("pending delegate seeds", () => {
	it("test_pending_seed_when_name_has_path_separator_refuses", () => {
		const dir = fs.mkdtempSync(join(tmpdir(), "rine-pending-"));
		try {
			const seed = new Uint8Array(32).fill(7);
			for (const name of ["../escape", "a/b", "", "UPPER"])
				expect(() => savePendingDelegateSeed(dir, name, seed)).toThrow("--name");
			expect(() => loadPendingDelegateSeed(dir, "../escape")).toThrow("--name");
			savePendingDelegateSeed(dir, "fleet", seed);
			expect(loadPendingDelegateSeed(dir, "fleet")).toEqual(seed);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
