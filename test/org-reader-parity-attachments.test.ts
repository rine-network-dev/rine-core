import { describe, expect, it } from "vitest";
import { toBase64Url } from "../src/crypto/keys.js";
import { type RecordedCase, recordedCases, replayRead } from "./org-reader-recorded.js";

/** The content key and commitment every recorded manifest carries; no page may show either. */
const KEY = toBase64Url(new Uint8Array(32).fill(7));
const KEY_COMMIT = toBase64Url(new Uint8Array(32).fill(9));

const everyCase = [
	...recordedCases("org-reader"),
	...recordedCases("org-reader-open"),
	...recordedCases("hostile"),
];
const manifestCases = recordedCases("hostile").filter((recorded) => recorded.name.startsWith("attachments-"));

const textOf = (page: Record<string, unknown>): (string | null)[] =>
	(page.items as { text: string | null }[]).map((item) => item.text);

/** The text Python's reader showed for the recorded case `name`. */
const text = (name: string): (string | null)[] => {
	const recorded = manifestCases.find((candidate) => candidate.name === name) as RecordedCase;
	return textOf((recorded.reads[0] as { page: Record<string, unknown> }).page);
};

describe("the reader replayed over bodies that carry an attachment manifest", () => {
	it("covers_well_formed_malformed_nan_infinity_and_deep_manifests", () => {
		expect(manifestCases.map((recorded) => recorded.name)).toEqual(
			expect.arrayContaining([
				"attachments-blob-listed",
				"attachments-inline-and-blob",
				"attachments-malformed-key",
				"attachments-malformed-count",
				"attachments-nan-beside-manifest",
				"attachments-infinity-beside-manifest",
				"attachments-nan-in-manifest-entry",
				"attachments-deep-nesting-beside-manifest",
				"attachments-byte-order-mark",
			]),
		);
	});

	for (const recorded of manifestCases) {
		it(`reads_${recorded.name}_as_python_did`, async () => {
			for (const read of recorded.reads) {
				expect(read.raised, "Python returned a page").toBeUndefined();
				expect(await replayRead(recorded, read)).toEqual({ page: read.page });
			}
		});
	}

	it("keeps_a_nan_beside_a_manifest_in_the_text_and_withholds_a_body_too_deep_to_parse", () => {
		expect(text("attachments-nan-beside-manifest")).toEqual(['{"text":"see attached","x":NaN}']);
		expect(text("attachments-infinity-beside-manifest")).toEqual([
			'{"text":"see attached","up":Infinity,"down":-Infinity}',
		]);
		expect(text("attachments-deep-nesting-beside-manifest")).toEqual([""]);
		expect(text("attachments-byte-order-mark")).toEqual(['{"text":"see attached"}']);
	});

	it("withholds_every_body_that_names_a_blob_entry_the_reader_cannot_strip", () => {
		const withheld = manifestCases.filter(
			(recorded) =>
				recorded.name.startsWith("attachments-unparsed-") ||
				recorded.name.startsWith("attachments-blob-entry-") ||
				recorded.name === "attachments-prose-quotes-key-commit",
		);
		expect(withheld.length).toBeGreaterThanOrEqual(24);
		for (const recorded of withheld) {
			expect(text(recorded.name), recorded.name).toEqual([""]);
		}
	});

	it("shows_prose_that_mentions_attachments_as_sent_and_keeps_a_marker_character_in_valid_text", () => {
		expect(text("attachments-prose-names-attachments")).toEqual([
			"Please see the attachments; the {key} is in the folder.",
		]);
		expect(text("attachments-prose-bracket-names-attachments")).toEqual(["[draft] see attachments"]);
		expect(text("attachments-prose-windows-path")).toEqual(["[see C:\\users\\me\\docs]"]);
		expect(text("attachments-private-use-text-beside-manifest")).toEqual(['{"text":"\\ue000NaN"}']);
	});
});

describe("no content key leaves the reader", () => {
	for (const recorded of everyCase) {
		it(`shows_no_key_material_in_${recorded.name}_in_either_stack`, async () => {
			for (const read of recorded.reads) {
				const replayed = await replayRead(recorded, read);
				for (const side of [JSON.stringify(read.page ?? null), JSON.stringify(replayed)]) {
					expect(side).not.toContain(KEY);
					expect(side).not.toContain(KEY_COMMIT);
				}
			}
		});
	}
});
