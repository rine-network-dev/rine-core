import { describe, expect, it } from "vitest";
import { attachmentsFromPlaintext } from "../src/files/index.js";
import { loadVector } from "./files-local-support.js";

interface DeepCase {
	id: string;
	prefix: string;
	open: string;
	close: string;
	depth: number;
	suffix: string;
	expect: string;
}

const cases = loadVector<{ deep_payloads: DeepCase[] }>("manifest.json", "files").deep_payloads;

describe("a payload nested past the parser's depth", () => {
	it.each(cases)("has no attachments and is not malformed: $id", (c) => {
		const text = c.prefix + c.open.repeat(c.depth) + c.close.repeat(c.depth) + c.suffix;
		expect(c.expect).toBe("no_manifest");
		expect(attachmentsFromPlaintext(text)).toEqual({ attachments: [], malformed: null });
	});
});
