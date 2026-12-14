import { describe, expect, it } from "vitest";
import { splitPayload } from "../src/org-reader/attachments.js";

const KEY = "KEYVALUEabcdef0123456789";
const KEY_COMMIT = "COMMITVALUEabcdef0123456789";

/** A body whose manifest holds the two values no reader may show; it parses as JSON. */
const good = JSON.stringify({
	text: "hi",
	attachments: [{ kind: "blob", name: "plan.pdf", key: KEY, key_commit: KEY_COMMIT }],
});
const inSingleQuotes = good.replaceAll('"', "'");
const utf16 = (text: string) => [...text].map((char) => `${char}\0`).join("");
const swap = (from: string, to: string) => good.replace(from, to);

/** One body per shape of failure: each carries a manifest that no receiver opens. */
const unparsed: Record<string, string> = {
	trailing_x: `${good}x`,
	trailing_brace: `${good}}`,
	trailing_nul: `${good}\0`,
	trailing_newline_text: `${good}\nthanks`,
	trailing_comment: `${good}//c`,
	two_objects: good + good,
	object_then_array: `${good}[]`,
	bom_after_space: `\u0020\uFEFF${good}`,
	bom_between_members: swap('"attachments"', '\uFEFF"attachments"'),
	bom_at_end: `${good}\uFEFF`,
	lead_nbsp: `\u00A0${good}`,
	lead_line_separator: `\u2028${good}`,
	lead_vertical_tab: `\u000b${good}`,
	lead_form_feed: `\u000c${good}`,
	lead_nul: `\0${good}`,
	lead_zero_width_space: `\u200B${good}`,
	comment_inside: `{/*c*/${good.slice(1)}`,
	single_quotes: inSingleQuotes,
	trailing_comma: good.replace(/}$/, ",}"),
	unquoted_key: good.replace('"text"', "text"),
	hex_number: good.replace(/}$/, ',"n":0x10}'),
	lowercase_nan: good.replace(/}$/, ',"x":nan}'),
	bad_escape: good.replace('"hi"', '"h\\qi"'),
	raw_newline_in_string: good.replace('"hi"', '"h\ni"'),
	truncated: good.slice(0, -1),
	escaped_member_name: `${swap('"attachments"', '"attachm\\u0065nts"')}x`,
	escaped_member_name_and_nan: `${swap('"attachments"', '"attachm\\u0065nts"')}`.replace(/}$/, ',"x":NaN}x'),
	utf16_with_bom: `\uFFFD\uFFFD${utf16(good)}`,
	utf16_without_bom: utf16(good),
	trailing_nan: `${good}NaN`,
	negative_nan: good.replace(/}$/, ',"x":-NaN}'),
	plus_infinity: good.replace(/}$/, ',"x":+Infinity}'),
	nan_nan: good.replace(/}$/, ',"x":NaNNaN}'),
	infinity_x: good.replace(/}$/, ',"x":Infinityx}'),
	nan_as_member_name: `{NaN:1,${good.slice(1)}`,
	nan_with_unterminated_string: good.replace(/}$/, ',"x":NaN,"s":"abc}'),
	...Object.fromEntries(
		[
			["hangul_filler", "\u3164"],
			["halfwidth_filler", "\uFFA0"],
			["braille_blank", "\u2800"],
			["combining_grapheme_joiner", "\u034F"],
			["combining_acute", "\u0301"],
			["variation_selector", "\uFE0F"],
			["private_use", "\uE000"],
		].map(([name, lead]) => [`invisible_lead_${name}`, `${lead}${good}`]),
	),
	...Object.fromEntries(
		[
			["code_fence", "```json\n", "\n```"],
			["xssi", ")]}'\n", ""],
			["letter", "x", ""],
			["quote", "> ", ""],
			["paren", "(", ")"],
			["string", '"hi"', ""],
			["number", "1 ", ""],
			["null", "null", ""],
			["nan", "NaN", ""],
			["infinity", "Infinity ", ""],
			["prose_nan", "see NaN: ", ""],
		].map(([name, lead, tail]) => [`visible_lead_${name}`, `${lead}${good}${tail}`]),
	),
	nan_body_after_letter: `x${good.replace('"hi"', "NaN")}`,
	nan_body_in_fence: `\`\`\`json\n${good.replace('"hi"', "NaN")}\n\`\`\``,
	escaped_key_commit_name: `${swap('"key_commit"', '"\\u006bey_commit"')}x`,
	escaped_key_commit_name_valid: swap('"attachments"', '"files"').replace('"key_commit"', '"\\u006bey_commit"'),
	escaped_alg_value_valid: swap('"attachments"', '"files"').replace('"key_commit"', '"alg"').replace(KEY_COMMIT, 'rine\\u002ev1\\u002eblob'),
	upper_u_escape_in_name: `${swap('"attachments"', '"\\U0061ttachments"')}x`,
	soft_hyphen_in_name: `${swap("attachments", "atta\u00ADchments")}x`,
	zero_width_space_in_name: `${swap("attachments", "atta\u200Bchments")}x`,
	control_in_name: swap("attachments", "atta\u0001chments"),
	soft_hyphen_in_name_valid: swap("attachments", "atta\u00ADchments"),
	bom_in_name_valid: swap('"attachments"', '"\uFEFFattachments"'),
	member_renamed_valid: swap('"attachments"', '"files"'),
	nested_member_valid: `{"text":"hi","inner":${good}}`,
	manifest_as_text_member_valid: JSON.stringify({ text: good }),
	manifest_as_top_array_valid: `[${good}]`,
	manifest_as_json_string_valid: JSON.stringify(good),
};

describe("a body that carries a blob entry the reader cannot strip", () => {
	it.each(Object.entries(unparsed))("shows_no_key_for_%s_and_is_withheld", (_name, body) => {
		const { text, manifest } = splitPayload(body);
		expect(text).toBe("");
		expect(JSON.stringify([text, manifest])).not.toContain(KEY);
		expect(JSON.stringify([text, manifest])).not.toContain(KEY_COMMIT);
	});
});

describe("an ordinary message that is not JSON", () => {
	it.each([
		"hello there",
		"Please see the attachments and keep the key safe",
		"the {attachments} are in the key folder",
		'a note: "attachments" is a word, so is {key}',
		"attachments",
		"x{y} attachments [1]",
		"\u00A0spaced prose about attachments",
		"[draft",
		"",
		"Please send the key, it is in the folder",
		"[draft] see attachments",
		"{see attachments}",
		"  [WIP] attachments pending",
		"\u00A0[note] attachments",
		"[ ] upload attachments",
		"{level=info} attachments uploaded",
		'{"text":"see attachments"',
		"[unicode] write \\u00e9 for e-acute",
		"[see C:\\users\\me\\docs]",
		"{path: C:\\updates}",
	])("is_shown_as_sent_%j", (body) => {
		expect(splitPayload(body).text).toBe(body);
	});

	it("is_shown_as_sent_when_it_looks_like_json_but_names_no_manifest", () => {
		for (const body of ["{not json}", "[1, 2", "{'text':'hi'}", '{"text":"hi"}x']) {
			expect(splitPayload(body).text).toBe(body);
		}
	});
});

describe("a message that merely quotes a name only a blob entry spells", () => {
	it.each([
		"the key_commit field is 32 bytes",
		"alg is rine.v1.blob for these",
		"the \\u006bey_commit field",
		"rine\\u002ev1\\u002eblob",
		'{"text":"the key_commit field"}',
		utf16("key_commit"),
	])("is_withheld_%j", (body) => {
		expect(splitPayload(body).text).toBe("");
	});
});

describe("a body that parses", () => {
	it.each([
		["a raw marker character beside NaN text", { text: "\uE000NaN" }, '{"text":"\\ue000NaN"}'],
		["a marker character after an escaped quote", { text: 'abc"\uE000Infinity' }, '{"text":"abc\\"\\ue000Infinity"}'],
		["a marker character in a member name", { "\uE000-Infinity": 1 }, '{"\\ue000-Infinity":1}'],
	])("keeps_its_text_exactly_for_%s", (_name, members, expected) => {
		const body = JSON.stringify({ ...members, attachments: [{ key: KEY, key_commit: KEY_COMMIT }] });
		expect(splitPayload(body).text).toBe(expected);
	});
});
