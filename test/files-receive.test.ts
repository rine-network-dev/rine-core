import { describe, expect, it } from "vitest";
import {
	RECEIVE_ATTACHMENT_LIMIT,
	attachmentsFromPlaintext,
	buildAttachments,
	cipherSizeFor,
	readAttachment,
} from "../src/files/index.js";
import { toBase64Url } from "../src/crypto/keys.js";
import type { HttpClient } from "../src/http.js";

const utf8 = (text: string) => new TextEncoder().encode(text);

async function inlinePlaintext(names: string[]): Promise<string> {
	const built = await buildAttachments(
		{} as HttpClient,
		names.map((name) => ({ name, bytes: utf8(`body of ${name}`) })),
		{ payload: { text: "hi" } },
	);
	return JSON.stringify(built.payload);
}

describe("attachmentsFromPlaintext", () => {
	it("returns the validated entries of a payload a sender built, ready for readAttachment", async () => {
		const received = attachmentsFromPlaintext(await inlinePlaintext(["a.txt", "b.txt"]));

		expect(received.malformed).toBeNull();
		expect(received.attachments.map(({ index, entry }) => [index, entry.name])).toEqual([[0, "a.txt"], [1, "b.txt"]]);
		expect(new TextDecoder().decode(await readAttachment({} as HttpClient, received, 1))).toBe("body of b.txt");
	});

	describe("a blob entry", () => {
		const blobId = "33333333-3333-4333-8333-333333333333";
		const digest = toBase64Url(new Uint8Array(32).fill(1));
		const plaintext = JSON.stringify({
			attachments: [
				{
					kind: "blob",
					name: "p.pdf",
					media_type: "application/pdf",
					size: 10,
					sha256_plain: digest,
					alg: "rine.v1.blob",
					blob_id: blobId,
					cipher_size: cipherSizeFor(10),
					sha256_cipher: digest,
					key: digest,
					key_commit: digest,
				},
			],
		});

		it.each([
			["lists it", [{ blob_id: blobId }], true],
			["does not list it", [], false],
			["gives no list at all", undefined, undefined],
		])("is granted only as the message's blob list says when the message %s", (_label, blobs, granted) => {
			expect(attachmentsFromPlaintext(plaintext, blobs).attachments[0]?.granted).toBe(granted);
		});
	});

	it.each([
		["no payload", undefined],
		["an empty payload", ""],
		["text that is not JSON", "plain words"],
		["a JSON string", '"hello"'],
		["an array", "[1,2]"],
		["an object without attachments", '{"text":"hi"}'],
	])("finds no attachments in %s and calls it well-formed", (_label, plaintext) => {
		expect(attachmentsFromPlaintext(plaintext)).toEqual({ attachments: [], malformed: null });
	});

	it("reports a malformed manifest whole: the entry that failed, and none of the others", () => {
		const plaintext = JSON.stringify({ attachments: [{ kind: "inline", name: "a.txt", media_type: "text/plain", size: 1, sha256_plain: "A".repeat(43), text: "a" }, { kind: "nope" }] });
		const received = attachmentsFromPlaintext(plaintext);

		expect(received.attachments).toEqual([]);
		expect(received.malformed).toMatchObject({ index: expect.any(Number) });
	});

	it("takes the highest per-message count of any tier and refuses one more", () => {
		const entry = { kind: "inline", name: "a.txt", media_type: "text/plain", size: 0, sha256_plain: "A".repeat(43), text: "" };
		const over = JSON.stringify({ attachments: Array.from({ length: RECEIVE_ATTACHMENT_LIMIT + 1 }, () => entry) });
		expect(attachmentsFromPlaintext(over).malformed).toEqual({ reason: "too_many_attachments" });
	});
});
