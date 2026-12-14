import { describe, expect, it } from "vitest";
import {
	BadFileNameError,
	MAX_NAME_BYTES,
	MAX_NAME_CHARS,
	SaveRefusedError,
	defaultSaveDir,
	messageShort,
	safeSaveName,
	sanitizeName,
	spaceShort,
} from "../src/files/index.js";
import { withSuffix } from "../src/files/save-names.js";
import { type Templated, expand, fill, loadVector, remove, scratchDir } from "./files-local-support.js";

interface Slot {
	message_short: string;
	index: number;
}
type Outcome = { ok: true; [key: string]: unknown } | { ok: false; reason: string };

const names = loadVector<{
	constants: { max_chars: number; max_bytes: number };
	accept: { raw: Templated; stored: Templated }[];
	refuse: string[];
	stable_under_reapplication: Templated[];
}>("names.json");
const saveNames = loadVector<{
	max_name_bytes: number;
	message_short: { id: string; expect: Outcome & { value?: string } }[];
	safe_save_name: { slot: Slot; name: Templated; expect: Outcome & { name?: Templated } }[];
	with_suffix: { name: string; n: number; expect: string }[];
}>("save-names.json");
const defaultDirs = loadVector<{
	cases: {
		name: string;
		env: Record<string, string>;
		home: string;
		agent: string;
		expect: Outcome & { path?: string };
	}[];
}>("default-dir.json");

function refusedWith(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof SaveRefusedError) return error.reason;
		throw error;
	}
	throw new Error("expected a SaveRefusedError");
}

describe("safeSaveName for a space file", () => {
	it("prefixes <space_short>-v<n>- and refuses a malformed slot", () => {
		const short = spaceShort("abcdef12-3456-4789-8abc-def012345678");

		expect(short).toBe("abcdef12");
		expect(safeSaveName({ spaceShort: short, version: 3 }, "notes/plan.txt")).toBe("abcdef12-v3-plan.txt");
		expect(refusedWith(() => safeSaveName({ spaceShort: "XYZ", version: 3 }, "a.txt"))).toBe("bad_slot");
		expect(refusedWith(() => safeSaveName({ spaceShort: short, version: -1 }, "a.txt"))).toBe("bad_slot");
	});
});

describe("sanitizeName vectors", () => {
	it("pins the shared limits", () => {
		expect(MAX_NAME_CHARS).toBe(names.constants.max_chars);
		expect(MAX_NAME_BYTES).toBe(names.constants.max_bytes);
		expect(MAX_NAME_BYTES).toBe(saveNames.max_name_bytes);
	});

	it.each(names.accept.map((c, i) => [i, c] as const))("accepts case %i", (_i, c) => {
		expect(sanitizeName(expand(c.raw))).toBe(expand(c.stored));
	});

	it.each(names.refuse.map((raw) => [JSON.stringify(raw), raw] as const))(
		"refuses %s",
		(_label, raw) => {
			expect(() => sanitizeName(raw)).toThrow(BadFileNameError);
		},
	);

	it.each(names.stable_under_reapplication.map((raw, i) => [i, raw] as const))(
		"is stable under reapplication, case %i",
		(_i, raw) => {
			const once = sanitizeName(expand(raw));
			expect(sanitizeName(once)).toBe(once);
		},
	);

	it("keeps a name that differs only in a space apart", () => {
		expect(sanitizeName("a b.csv")).not.toBe(sanitizeName("a-b.csv"));
	});
});

describe("saved name vectors", () => {
	it.each(saveNames.message_short.map((c) => [c.id, c] as const))("messageShort(%j)", (_id, c) => {
		if (c.expect.ok) expect(messageShort(c.id)).toBe(c.expect.value);
		else expect(refusedWith(() => messageShort(c.id))).toBe(c.expect.reason);
	});

	it.each(saveNames.safe_save_name.map((c, i) => [i, c] as const))("safeSaveName case %i", (_i, c) => {
		const slot = { messageShort: c.slot.message_short, index: c.slot.index };
		const name = expand(c.name);
		if (c.expect.ok) {
			const saved = safeSaveName(slot, name);
			expect(saved).toBe(expand(c.expect.name as Templated));
			expect(Buffer.byteLength(saved)).toBeLessThanOrEqual(MAX_NAME_BYTES);
		} else {
			expect(refusedWith(() => safeSaveName(slot, name))).toBe(c.expect.reason);
		}
	});

	it.each(saveNames.with_suffix.map((c) => [`${c.name} #${c.n}`, c] as const))("withSuffix %s", (_l, c) => {
		expect(withSuffix(c.name, c.n)).toBe(c.expect);
	});
});

describe("defaultSaveDir vectors", () => {
	it.each(defaultDirs.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
		const tmp = scratchDir();
		try {
			const env = Object.fromEntries(Object.entries(c.env).map(([k, v]) => [k, fill(v, tmp)]));
			if (c.expect.ok) {
				expect(defaultSaveDir(c.agent, env, fill(c.home, tmp))).toBe(fill(c.expect.path as string, tmp));
			} else {
				expect(refusedWith(() => defaultSaveDir(c.agent, env, fill(c.home, tmp)))).toBe(c.expect.reason);
			}
		} finally {
			remove(tmp);
		}
	});
});
