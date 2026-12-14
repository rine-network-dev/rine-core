import { describe, expect, it } from "vitest";
import { toBase64Url } from "../src/crypto/keys.js";
import { cipherSizeFor } from "../src/files/index.js";
import { splitPayload } from "../src/org-reader/attachments.js";
import { openDirect } from "../src/org-reader/direct.js";
import { pageToJson } from "../src/org-reader/page.js";
import { isParseFailure, parseRow } from "../src/org-reader/rows.js";
import {
	contextFor,
	envelopeFrom,
	orgWorld,
	party,
	rowOf,
	sealTo,
} from "./org-reader-world.js";

const BLOB_ID = "33333333-3333-4333-8333-333333333333";
const SECRET = toBase64Url(new Uint8Array(32).fill(7));
const COMMITMENT = toBase64Url(new Uint8Array(32).fill(9));
const CIPHER_HASH = toBase64Url(new Uint8Array(32).fill(5));
const PLAIN_HASH = toBase64Url(new Uint8Array(32).fill(1));
const KEY_MATERIAL = [SECRET, COMMITMENT, CIPHER_HASH, "rine.v1.blob", "sha256_cipher", "key_commit"];

const blobEntry = {
	kind: "blob",
	name: "plan.pdf",
	media_type: "application/pdf",
	size: 10,
	sha256_plain: PLAIN_HASH,
	alg: "rine.v1.blob",
	blob_id: BLOB_ID,
	cipher_size: cipherSizeFor(10),
	sha256_cipher: CIPHER_HASH,
	key: SECRET,
	key_commit: COMMITMENT,
};

const payload = (over: Record<string, unknown> = {}) =>
	JSON.stringify({ text: "see attached", attachments: [blobEntry], ...over });

/** A 1:1 message `a` sent to `b`, opened by the real reader and serialised as a page. */
async function shown(body: string, blobs: Parameters<typeof rowOf>[0]["blobs"] = null) {
	const { world, key } = orgWorld();
	const [a, b] = [world.addAgent(), world.addAgent()];
	const envelope = envelopeFrom(a, b.id, new TextEncoder().encode(body));
	const row = rowOf({
		sender: party(a),
		recipient: party(b),
		ciphertext: sealTo(b, envelope),
		keyGen: a.gen,
		blobs,
	});
	const message = await openDirect(contextFor(key, [world]), row);
	const page = { items: [message], nextCursor: null, findings: [] };
	return { message, wire: pageToJson(page), dumped: JSON.stringify(pageToJson(page)) };
}

describe("a message with an attachment, read by the org reader", () => {
	it("serialises_no_content_key_or_manifest_anywhere", async () => {
		const { message, dumped } = await shown(payload());
		expect(message.gap).toBeNull();
		for (const secret of KEY_MATERIAL) expect(dumped).not.toContain(secret);
		expect(JSON.parse(message.text ?? "")).toEqual({ text: "see attached" });
	});

	it("lists_the_display_fields_and_the_blobs_expiry_beside_the_text", async () => {
		const { wire } = await shown(payload(), [
			{ blobId: BLOB_ID, expires: "2027-01-01T00:00:00+00:00" },
		]);
		const [item] = wire.items as Record<string, unknown>[];
		expect(item).toMatchObject({
			attachments: [
				{
					index: 0,
					name: "plan.pdf",
					size: 10,
					media_type: "application/pdf",
					blob_id: BLOB_ID,
					expires: "2027-01-01T00:00:00+00:00",
				},
			],
			attachments_malformed: null,
		});
	});

	it("says_why_a_refused_manifest_was_dropped_and_still_withholds_its_keys", async () => {
		const { message, wire, dumped } = await shown(
			payload({ attachments: [{ ...blobEntry, key: "short" }] }),
		);
		const [item] = wire.items as Record<string, unknown>[];
		expect(item?.attachments).toEqual([]);
		expect(item?.attachments_malformed).toBe("bad_key");
		expect(message.text).toBe('{"text":"see attached"}');
		for (const secret of [COMMITMENT, CIPHER_HASH]) expect(dumped).not.toContain(secret);
	});

	it("leaves_a_payload_without_a_manifest_exactly_as_sent", async () => {
		const { message, wire } = await shown('{"text": "plain", "n": 1}');
		const [item] = wire.items as Record<string, unknown>[];
		expect(message.text).toBe('{"text": "plain", "n": 1}');
		expect(item).toMatchObject({ attachments: [], attachments_malformed: null });
	});
});

describe("splitPayload", () => {
	it("writes_the_remaining_text_as_python_does_compact_and_ascii_only", () => {
		const { text } = splitPayload(payload({ text: "café 😀", extra: { n: 1 } }));
		expect(text).toBe('{"text":"caf\\u00e9 \\ud83d\\ude00","extra":{"n":1}}');
	});

	it("keeps_a_payload_that_is_not_json_unchanged", () => {
		expect(splitPayload("not json").text).toBe("not json");
	});

	it.each([
		["NaN", ',"x":NaN', '{"text":"see attached","x":NaN}'],
		["Infinity", ',"x":Infinity', '{"text":"see attached","x":Infinity}'],
		["-Infinity", ',"x":-Infinity', '{"text":"see attached","x":-Infinity}'],
	])("drops_the_manifest_from_a_body_that_also_holds_%s_as_python_does", (_name, extra, expected) => {
		const { text } = splitPayload(payload().replace(/}$/, `${extra}}`));
		expect(text).toBe(expected);
		for (const secret of KEY_MATERIAL) expect(text).not.toContain(secret);
	});

	it.each(["\uFEFF", "\uFEFF\uFEFF\uFEFF"])("drops_the_manifest_behind_%j_leading_byte_order_marks", (marks) => {
		const { text } = splitPayload(marks + payload());
		expect(text).toBe('{"text":"see attached"}');
		for (const secret of KEY_MATERIAL) expect(text).not.toContain(secret);
	});

	it("leaves_a_body_with_a_byte_order_mark_and_no_manifest_as_sent", () => {
		const body = `\uFEFF{"text":"hi"}`;
		expect(splitPayload(body).text).toBe(body);
	});

	it("drops_the_manifest_when_the_bare_token_sits_inside_an_entry", () => {
		const { text } = splitPayload(payload().replace('"size":10', '"size":NaN'));
		expect(text).toBe('{"text":"see attached"}');
	});

	it("leaves_a_bare_word_inside_a_string_alone", () => {
		const { text } = splitPayload(payload({ note: 'say "NaN" or Infinity' }).replace(/}$/, ',"x":NaN}'));
		expect(text).toBe('{"text":"see attached","note":"say \\"NaN\\" or Infinity","x":NaN}');
	});

	it("withholds_a_body_whose_bare_tokens_still_do_not_parse_and_that_names_a_manifest", () => {
		const { text } = splitPayload(payload().replace(/}$/, ',"x":Infinityx}'));
		expect(text).toBe("");
	});

	it("withholds_a_body_nested_too_deep_to_write_back_without_failing_the_page", () => {
		const deep = `{"attachments":[${JSON.stringify(blobEntry)}],"d":${"[".repeat(20_000)}${"]".repeat(20_000)}}`;
		expect(splitPayload(deep)).toEqual({ text: "", manifest: { entries: [], malformed: null } });
	});
});

describe("a message nested too deep to rewrite, read by the org reader", () => {
	it("is_withheld_and_leaves_the_page_readable", async () => {
		const deep = `{"attachments":[${JSON.stringify(blobEntry)}],"d":${"[".repeat(20_000)}${"]".repeat(20_000)}}`;
		const { message, dumped } = await shown(deep);
		expect(message.gap).toBeNull();
		expect(message.text).toBe("");
		for (const secret of KEY_MATERIAL) expect(dumped).not.toContain(secret);
	});

	it("keeps_a_nan_body_from_showing_its_content_key", async () => {
		const { message, dumped } = await shown(payload().replace(/}$/, ',"x":NaN}'));
		expect(message.text).toBe('{"text":"see attached","x":NaN}');
		for (const secret of KEY_MATERIAL) expect(dumped).not.toContain(secret);
	});
});

describe("parseRow blobs", () => {
	const raw = (blobs: unknown) => ({
		id: "id-1",
		created_at: "2026-10-24T12:00:10Z",
		type: "rine.v1.dm",
		direction: "received",
		from: { agent_id: "a", handle: null, org_id: "o", own: false },
		to: null,
		group: null,
		conversation_id: "c",
		encryption_version: "hpke-hybrid-v2",
		payload: { encrypted_payload: "AQID", blobs },
	});

	it("reads_a_blobs_expiry_as_python_writes_it", () => {
		const row = parseRow(
			raw([{ blob_id: BLOB_ID, cipher_size: 42, state: "committed", expires_at: "2027-01-01T00:00:00.5Z" }]),
		);
		if (isParseFailure(row)) throw new Error("expected a row");
		expect(row.blobs).toEqual([{ blobId: BLOB_ID, expires: "2027-01-01T00:00:00.500000+00:00" }]);
	});

	it("takes_a_missing_list_as_none_and_a_malformed_one_as_a_malformed_row", () => {
		const none = parseRow(raw(undefined));
		if (isParseFailure(none)) throw new Error("expected a row");
		expect(none.blobs).toBeNull();
		expect(isParseFailure(parseRow(raw([{ blob_id: BLOB_ID }])))).toBe(true);
	});
});
