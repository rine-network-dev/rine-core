import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { ascii } from "../src/crypto/bytes.js";
import { toBase64Url } from "../src/crypto/keys.js";
import {
	AttachmentsKeyReservedError,
	AttachmentsNeedObjectPayloadError,
	AttachmentsTextNotStringError,
	type AttachmentEntry,
	INLINE_PAYLOAD_MAX,
	InlineBudgetExceededError,
	ManifestInvalidError,
	ForbiddenCharacterError,
	assertInlineBudget,
	attachToPayload,
	attachmentsDigest,
	fallbackLine,
	formatSize,
	mediaTypeProblem,
	nameProblem,
	parseIntegerJson,
	parseIntegerJsonBytes,
	noteProblem,
	payloadSchemaFor,
	pickEntryKind,
	replacedMessageIds,
	resolveReplaces,
	senderName,
	stripFallback,
	validateManifest,
} from "../src/files/index.js";
import { type InlineCeiling, ceilingPayload } from "./files-ceiling-support.js";
import { loadVector } from "./files-local-support.js";

type Entries = Record<string, unknown>[];
interface Manifests {
	constants: { inline_payload_max: number };
	payload_shape: { id: string; input: unknown; attachments: AttachmentEntry[]; expect: { payload?: unknown; error?: string } }[];
	names: { name: string; expect: string }[];
	meta_notes: { note: unknown; expect: string }[];
	sender_names: { input: string; name?: string; problem?: string }[];
	media_types: { media_type: string; expect: string }[];
	sizes: { size: number; text: string }[];
	fallback_line: { id: string; entries: { name: string; size: number }[]; line: string }[];
	attachments_digest: { id: string; text: string; entries: AttachmentEntry[]; digest: string }[];
	manifests: { id: string; attachments: unknown; limit: number; blob_ids: string[]; result: Record<string, unknown> }[];
	replaces: { id: string; current_sender: string; referenced: { sender_agent_id: string } | null; view: unknown }[];
	pick_kind: { id: string; utf8: boolean; size: number; force: boolean; serializedIfInline: number; kind: string }[];
	payload_schema: { blob_ids: string[]; payload_schema: string | null }[];
	manifests_raw_numbers: {
		id: string;
		attachments_json: string;
		limit: number;
		blob_ids: string[];
		/** False when the text is not JSON at all (`NaN`, `Infinity`): the parser refuses it and no verdict exists. */
		parses: boolean;
		result: Record<string, unknown> | null;
	}[];
	inline_ceiling: InlineCeiling;
}
const vectors = loadVector<Manifests>("manifest.json", "files");
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("names and media types", () => {
	it.each(vectors.names)("test_nameProblem_matchesVector: $expect", ({ name, expect: want }) => {
		expect(nameProblem(name) ?? "accept").toBe(want);
	});

	it.each(vectors.sender_names.map((c, i) => ({ ...c, i })))("test_senderName_matchesVector: case $i", (c) => {
		const result = senderName(c.input);
		expect("name" in result ? result.name : result.problem).toBe(c.name ?? c.problem);
	});

	it.each(vectors.meta_notes.map((c, i) => ({ ...c, i })))("test_noteProblem_matchesVector: case $i", ({ note, expect: want }) => {
		expect(noteProblem(note) ?? "accept").toBe(want);
	});

	it.each(vectors.media_types)("test_mediaTypeProblem_matchesVector: $media_type", ({ media_type, expect: want }) => {
		expect(mediaTypeProblem(media_type) ?? "accept").toBe(want);
	});
});

describe("fallback line and digest", () => {
	it.each(vectors.sizes)("test_formatSize_matchesVector: $size", ({ size, text }) => {
		expect(formatSize(size)).toBe(text);
	});

	it.each(vectors.fallback_line)("test_fallbackLine_matchesVector: $id", ({ entries, line }) => {
		expect(fallbackLine(entries)).toBe(line);
	});

	it("test_stripFallback_ownRendering_removesSuffixOnly", () => {
		const entries = [{ name: "main.py", size: 4012 }];
		const line = fallbackLine(entries);
		expect(stripFallback(`see attached\n\n${line}`, entries)).toBe("see attached");
		expect(stripFallback(line, entries)).toBe("");
		expect(stripFallback(`see attached\n\n[1 attachment: other.py (4 KB)]`, entries)).toBe(
			"see attached\n\n[1 attachment: other.py (4 KB)]",
		);
	});

	it.each(vectors.attachments_digest)("test_attachmentsDigest_matchesVector: $id", ({ text, entries, digest }) => {
		expect(hex(attachmentsDigest(text, entries))).toBe(digest);
	});

	it("test_attachmentsDigest_loneSurrogateText_isRefused", () => {
		expect(() => attachmentsDigest("a\ud800", [])).toThrow(ForbiddenCharacterError);
	});
});

describe("payload shape", () => {
	const errors: Record<string, new () => Error> = {
		attachments_need_object_payload: AttachmentsNeedObjectPayloadError,
		attachments_key_reserved: AttachmentsKeyReservedError,
		attachments_text_not_string: AttachmentsTextNotStringError,
	};

	it.each(vectors.payload_shape)("test_attachToPayload_matchesVector: $id", ({ input, attachments, expect: want }) => {
		if (want.error) {
			expect(() => attachToPayload(input, attachments)).toThrow(errors[want.error] as new () => Error);
		} else {
			expect(attachToPayload(input, attachments)).toEqual(want.payload);
		}
	});

	it.each(vectors.payload_schema)("test_payloadSchemaFor_matchesVector: $blob_ids", ({ blob_ids, payload_schema }) => {
		expect(payloadSchemaFor(blob_ids)).toBe(payload_schema);
	});

	it.each(vectors.pick_kind)("test_pickEntryKind_matchesVector: $id", ({ kind, ...input }) => {
		expect(pickEntryKind(input)).toBe(kind);
	});
});

describe("validateManifest", () => {
	const verdict = (attachments: unknown, limit: number, blobIds: string[]) => {
		const outcome = validateManifest(attachments, { limit, blobIds });
		if (!outcome.valid) return outcome;
		const entries = outcome.entries.map(({ index, entry, granted }) => ({
			index,
			kind: entry.kind,
			...(granted === undefined ? {} : { granted }),
		}));
		return { valid: true, entries };
	};

	it.each(vectors.manifests)("test_validateManifest_matchesVector: $id", ({ attachments, limit, blob_ids, result }) => {
		expect(verdict(attachments, limit, blob_ids)).toEqual(result);
	});

	it("test_validateManifest_withoutBlobIds_leavesTheGrantUnknown", () => {
		const entry = vectors.manifests.flatMap(({ attachments }) => (Array.isArray(attachments) ? attachments : [])).find((e) => e.kind === "blob");
		expect(entry).toBeDefined();
		const outcome = validateManifest([entry], { limit: 20 });
		expect(outcome).toMatchObject({ valid: true });
		expect(outcome.valid && outcome.entries[0]?.granted).toBeUndefined();
	});

	it.each(vectors.manifests_raw_numbers)(
		"test_validateManifest_rawNumberText_matchesVector: $id",
		({ attachments_json, limit, blob_ids, parses, result }) => {
			if (!parses) {
				expect(() => parseIntegerJson(attachments_json)).toThrow();
				return;
			}
			expect(verdict(parseIntegerJson(attachments_json), limit, blob_ids)).toEqual(result);
		},
	);

	it("test_parseIntegerJson_whenOnlyPlainDigits_thenKeepsThemAsNumbers", () => {
		expect(parseIntegerJson('{"a":[0,12,-3],"b":"4.0"}')).toEqual({ a: [0, 12, null], b: "4.0" });
	});

	it("test_parseIntegerJsonBytes_whenBomOrBadUtf8_thenRefuses", () => {
		expect(() => parseIntegerJsonBytes(Uint8Array.of(0xef, 0xbb, 0xbf, 0x7b, 0x7d))).toThrow();
		expect(() => parseIntegerJsonBytes(Uint8Array.of(0x22, 0xff, 0x22))).toThrow();
	});

	it("test_manifestInvalidError_carriesReasonAndIndex", () => {
		const error = new ManifestInvalidError("bad_name", 2);
		expect([error.code, error.reason, error.index]).toEqual(["manifest_invalid", "bad_name", 2]);
	});
});

describe("replaces", () => {
	it.each(vectors.replaces)("test_resolveReplaces_matchesVector: $id", ({ current_sender, referenced, view }) => {
		expect(resolveReplaces(current_sender, referenced)).toEqual(view);
	});

	it("test_replacedMessageIds_verified_listsEachMessageOnceInOrder", () => {
		const ref = (message_id: string) => ({ message_id, index: 0 });
		expect(replacedMessageIds([ref("b"), undefined, ref("a"), ref("b")], { verified: true })).toEqual(["b", "a"]);
	});

	it("test_replacedMessageIds_unverified_looksNothingUp", () => {
		expect(replacedMessageIds([{ message_id: "a", index: 0 }], { verified: false })).toEqual([]);
	});
});

describe("inline budget", () => {
	const { payload_len, payload_sha256, over_ceiling } = vectors.inline_ceiling;
	const payload = ceilingPayload(vectors.inline_ceiling);

	it("test_assertInlineBudget_exactlyAtCeiling_passes", () => {
		expect(vectors.constants.inline_payload_max).toBe(INLINE_PAYLOAD_MAX);
		expect(assertInlineBudget(payload)).toBe(payload_len);
		expect(hex(sha256(ascii(JSON.stringify(payload))))).toBe(payload_sha256);
	});

	it("test_assertInlineBudget_oneByteOver_isRefused", () => {
		const over = { ...payload, text: `${payload.text}x` };
		expect(() => assertInlineBudget(over)).toThrow(InlineBudgetExceededError);
		expect(over_ceiling).toEqual({ payload_len: INLINE_PAYLOAD_MAX + 1, expect: "inline_budget_exceeded" });
	});

	it("test_assertInlineBudget_loneSurrogateText_refusedBeforeMeasuring", () => {
		expect(() => assertInlineBudget({ text: "a\udc00" })).toThrow(ForbiddenCharacterError);
	});
});
