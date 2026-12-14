import { describe, expect, it } from "vitest";
import {
	ATTACHMENTS_SCHEMA,
	AttachmentsKeyReservedError,
	AttachmentsNeedObjectPayloadError,
	AttachmentsTextNotStringError,
	BlobIntegrityError,
	BlobNotFoundError,
	INLINE_PAYLOAD_MAX,
	InlineBudgetExceededError,
	ManifestInvalidError,
	buildAttachments,
	readAttachment,
	validateManifest,
} from "../src/files/index.js";
import type { AttachInput, AttachmentEntry, BlobEntry } from "../src/files/index.js";
import { API, type Fake, clientFor, fakeFetch, json } from "./files-blob-api-support.js";

const utf8 = (text: string) => new TextEncoder().encode(text);
const noNetwork = () => fakeFetch({});

/** A server and object store in one: uploads are kept, ids are numbered, downloads serve what was put. */
function storeFake() {
	const objects = new Map<string, Uint8Array>();
	let next = 0;
	const answers: Record<string, (r: { body: unknown }) => Response> = {};
	const fake: Fake = fakeFetch({});
	const impl = fake.fetch;
	const routed = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (method === "POST" && url === `${API}/blobs`) {
			const id = `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
			return json({ blob_id: id, upload: { method: "PUT", url: `https://store.test/${id}`, headers: { "If-None-Match": "*" }, expires_at: "x" }, expires_at: "x" }, 201);
		}
		const commit = /^https:\/\/api\.test\/blobs\/([^/]+)\/commit$/.exec(url);
		if (method === "POST" && commit) return json({ blob_id: commit[1], state: "committed", cipher_size: 0, expires_at: null });
		if (method === "PUT") {
			objects.set(url.split("/").pop() as string, init?.body as Uint8Array);
			return new Response(null, { status: 200 });
		}
		const presign = /^https:\/\/api\.test\/blobs\/([^/]+)$/.exec(url);
		if (method === "GET" && presign) {
			const object = objects.get(presign[1] as string) as Uint8Array;
			return json({ url: `https://store.test/${presign[1]}`, url_expires_at: "x", cipher_size: object.length, state: "committed", expires_at: null });
		}
		if (method === "GET" && url.startsWith("https://store.test/")) return new Response(objects.get(url.split("/").pop() as string) as Uint8Array<ArrayBuffer>);
		return answers[`${method} ${url}`]?.({ body: init?.body }) ?? impl(input, init);
	}) as typeof fetch;
	const requests = fake.requests;
	const wrapped: Fake = { fetch: ((input: string | URL | Request, init?: RequestInit) => {
		requests.push({ url: String(input), method: init?.method ?? "GET", headers: {}, redirect: init?.redirect, body: init?.body });
		return routed(input, init);
	}) as typeof fetch, requests };
	return { fake: wrapped, objects };
}

const blobsOf = (entries: readonly AttachmentEntry[]): BlobEntry[] => entries.filter((e): e is BlobEntry => e.kind === "blob");
const asValidated = (entries: AttachmentEntry[], blobIds?: string[]) => {
	const result = validateManifest(entries, { limit: 20, blobIds });
	if (!result.valid) throw new Error(`manifest refused: ${result.reason}`);
	return { attachments: result.entries };
};

describe("buildAttachments: inline or blob", () => {
	it("sends a small text file inline and touches no network", async () => {
		const fake = noNetwork();
		const built = await buildAttachments(clientFor(fake), [{ name: "main.py", bytes: utf8("print(1)\n"), mediaType: "text/x-python" }], {
			payload: { text: "see attached" },
			fetch: fake.fetch,
		});
		expect(fake.requests).toHaveLength(0);
		expect(built.entries).toMatchObject([{ kind: "inline", name: "main.py", media_type: "text/x-python", size: 9, text: "print(1)\n" }]);
		expect(built.blobIds).toEqual([]);
		expect(built.payloadSchema).toBeNull();
		expect(built.payload.text).toBe("see attached\n\n[1 attachment: main.py (9 B)]");
		expect(built.payload.attachments).toBe(built.entries);
	});

	it("uploads bytes that are not UTF-8 as a blob the manifest can open again", async () => {
		const { fake } = storeFake();
		const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x80, 1, 2, 3]);
		const built = await buildAttachments(clientFor(fake), [{ name: "data.bin", bytes }], { fetch: fake.fetch });
		const [entry] = blobsOf(built.entries);
		expect(entry).toMatchObject({ kind: "blob", name: "data.bin", media_type: "application/octet-stream", size: 7, alg: "rine.v1.blob" });
		expect(built.blobIds).toEqual([entry?.blob_id]);
		expect(built.payloadSchema).toBe(ATTACHMENTS_SCHEMA);
		expect(built.payload.text).toBe("[1 attachment: data.bin (7 B)]");
		const manifest = asValidated(built.entries, built.blobIds);
		expect(await readAttachment(clientFor(fake), manifest, 0, { fetch: fake.fetch })).toEqual(bytes);
	});

	it("honours inline: false by sending text as a blob", async () => {
		const { fake } = storeFake();
		const built = await buildAttachments(clientFor(fake), [{ name: "a.txt", bytes: utf8("hello"), inline: false }], { fetch: fake.fetch });
		expect(built.entries.map((e) => e.kind)).toEqual(["blob"]);
	});

	it("refuses inline: true for a file that cannot go inline, before any upload", async () => {
		const fake = noNetwork();
		const client = clientFor(fake);
		const binary = await buildAttachments(client, [{ name: "a.bin", bytes: new Uint8Array([0xff]), inline: true }], { fetch: fake.fetch }).catch((e: unknown) => e);
		expect(binary).toBeInstanceOf(ManifestInvalidError);
		expect(binary).toMatchObject({ reason: "inline_text_missing", index: 0 });
		const long = await buildAttachments(client, [{ name: "a.txt", bytes: utf8("x".repeat(40_000)), inline: true }], { fetch: fake.fetch }).catch((e: unknown) => e);
		expect(long).toBeInstanceOf(InlineBudgetExceededError);
		expect(fake.requests).toHaveLength(0);
	});

	it("keeps the BOM and every byte of an inline text, so size and hash match the file", async () => {
		const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]);
		const built = await buildAttachments(clientFor(noNetwork()), [{ name: "bom.txt", bytes }]);
		const manifest = asValidated(built.entries, []);
		expect(await readAttachment(clientFor(noNetwork()), manifest, 0)).toEqual(bytes);
	});

	it("moves a text to a blob when the inline budget would not hold for the entries after it", async () => {
		const kinds = new Set<string>();
		for (let textLength = 16_000; textLength <= 20_000; textLength += 250) {
			const { fake } = storeFake();
			const built = await buildAttachments(
				clientFor(fake),
				[
					{ name: "big.txt", bytes: utf8("a".repeat(30_000)) },
					{ name: "data.bin", bytes: new Uint8Array([0xff, 1, 2]) },
				],
				{ payload: { text: "t".repeat(textLength) }, fetch: fake.fetch },
			);
			kinds.add(built.entries[0]?.kind as string);
			expect(utf8(JSON.stringify(built.payload)).length).toBeLessThanOrEqual(INLINE_PAYLOAD_MAX);
		}
		expect([...kinds].sort()).toEqual(["blob", "inline"]);
	});
});

describe("buildAttachments: refusals come before any upload", () => {
	const binary: AttachInput = { name: "a.bin", bytes: new Uint8Array([0xff, 1]) };

	it("refuses an empty list, a bad name and a bad media type", async () => {
		const fake = noNetwork();
		const client = clientFor(fake);
		expect(await buildAttachments(client, []).catch((e: unknown) => e)).toMatchObject({ reason: "bad_count" });
		expect(await buildAttachments(client, [binary, { name: "a/b", bytes: utf8("x") }]).catch((e: unknown) => e)).toMatchObject({ reason: "bad_name", index: 1 });
		expect(await buildAttachments(client, [{ ...binary, mediaType: "Text/Plain" }]).catch((e: unknown) => e)).toMatchObject({ reason: "bad_media_type", index: 0 });
		expect(fake.requests).toHaveLength(0);
	});

	it("normalises a sender's name to NFC", async () => {
		const built = await buildAttachments(clientFor(noNetwork()), [{ name: "café.txt", bytes: utf8("x") }]);
		expect(built.entries[0]?.name).toBe("café.txt");
	});

	it.each([
		["a payload that is not an object", [1, 2], AttachmentsNeedObjectPayloadError],
		["a payload with an attachments key", { attachments: [] }, AttachmentsKeyReservedError],
		["a payload whose text is not a string", { text: 5 }, AttachmentsTextNotStringError],
	])("refuses %s", async (_label, payload, error) => {
		const fake = noNetwork();
		const result = await buildAttachments(clientFor(fake), [binary], { payload, fetch: fake.fetch }).catch((e: unknown) => e);
		expect(result).toBeInstanceOf(error);
		expect(fake.requests).toHaveLength(0);
	});

	it("refuses a payload too large for the inline budget even with every file as a blob", async () => {
		const fake = noNetwork();
		const result = await buildAttachments(clientFor(fake), [binary], { payload: { text: "t".repeat(INLINE_PAYLOAD_MAX) }, fetch: fake.fetch }).catch((e: unknown) => e);
		expect(result).toBeInstanceOf(InlineBudgetExceededError);
		expect(fake.requests).toHaveLength(0);
	});

	it("carries a replaces claim on the new entry", async () => {
		const replaces = { message_id: "0b5d4c1e-7a39-4f6e-9c0a-1d2e3f405162", index: 1 };
		const built = await buildAttachments(clientFor(noNetwork()), [{ name: "v2.txt", bytes: utf8("x"), replaces }]);
		expect(built.entries[0]).toMatchObject({ replaces });
	});
});

describe("buildAttachments: forwarding", () => {
	it("reuses a received blob entry without uploading and lists its id", async () => {
		const { fake } = storeFake();
		const first = await buildAttachments(clientFor(fake), [{ name: "data.bin", bytes: new Uint8Array([0xff, 1, 2]), replaces: { message_id: "0b5d4c1e-7a39-4f6e-9c0a-1d2e3f405162", index: 0 } }], { fetch: fake.fetch });
		const received = first.entries[0] as BlobEntry;
		const before = fake.requests.length;
		const forwarded = await buildAttachments(clientFor(fake), [received, received], { payload: { text: "fwd" }, fetch: fake.fetch });
		expect(fake.requests).toHaveLength(before);
		expect(forwarded.blobIds).toEqual([received.blob_id]);
		expect(forwarded.payloadSchema).toBe(ATTACHMENTS_SCHEMA);
		const [one] = forwarded.entries as BlobEntry[];
		expect(one).toMatchObject({ blob_id: received.blob_id, key: received.key, key_commit: received.key_commit, sha256_cipher: received.sha256_cipher });
		expect(one).not.toHaveProperty("replaces");
		expect(received).toHaveProperty("replaces");
	});

	it("forwards an inline entry as it is", async () => {
		const first = await buildAttachments(clientFor(noNetwork()), [{ name: "a.txt", bytes: utf8("hi") }]);
		const forwarded = await buildAttachments(clientFor(noNetwork()), first.entries);
		expect(forwarded.entries).toEqual(first.entries);
		expect(forwarded.blobIds).toEqual([]);
	});
});

describe("readAttachment", () => {
	it("returns the text of an inline entry without any request", async () => {
		const fake = noNetwork();
		const built = await buildAttachments(clientFor(fake), [{ name: "a.txt", bytes: utf8("héllo") }]);
		const bytes = await readAttachment(clientFor(fake), asValidated(built.entries, []), 0, { fetch: fake.fetch });
		expect(new TextDecoder().decode(bytes)).toBe("héllo");
		expect(fake.requests).toHaveLength(0);
	});

	it("does not fetch a blob the message's blob_ids did not grant", async () => {
		const { fake } = storeFake();
		const built = await buildAttachments(clientFor(fake), [{ name: "a.bin", bytes: new Uint8Array([0xff]) }], { fetch: fake.fetch });
		const before = fake.requests.length;
		const manifest = asValidated(built.entries, []);
		expect(manifest.attachments[0]).toMatchObject({ granted: false });
		expect(await readAttachment(clientFor(fake), manifest, 0, { fetch: fake.fetch }).catch((e: unknown) => e)).toBeInstanceOf(BlobNotFoundError);
		expect(fake.requests).toHaveLength(before);
	});

	it("opens a blob of a message that came without blob_ids by asking the server", async () => {
		const { fake } = storeFake();
		const bytes = new Uint8Array([7, 8, 9]);
		const built = await buildAttachments(clientFor(fake), [{ name: "a.bin", bytes }], { fetch: fake.fetch });
		const manifest = asValidated(built.entries);
		expect(manifest.attachments[0]?.granted).toBeUndefined();
		expect(await readAttachment(clientFor(fake), manifest, 0, { fetch: fake.fetch })).toEqual(bytes);
	});

	it("refuses an object the store changed, and gives no plaintext", async () => {
		const { fake, objects } = storeFake();
		const built = await buildAttachments(clientFor(fake), [{ name: "a.bin", bytes: new Uint8Array([0xff, 1, 2, 3]) }], { fetch: fake.fetch });
		const [id] = built.blobIds as [string];
		const object = objects.get(id) as Uint8Array;
		const tampered = new Uint8Array(object);
		tampered[object.length - 1] = (tampered[object.length - 1] ?? 0) ^ 1;
		objects.set(id, tampered);
		const error = await readAttachment(clientFor(fake), asValidated(built.entries, built.blobIds), 0, { fetch: fake.fetch }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BlobIntegrityError);
		expect(error).toMatchObject({ step: "sha256_cipher" });
	});

	it("rejects an index the message does not have", async () => {
		const built = await buildAttachments(clientFor(noNetwork()), [{ name: "a.txt", bytes: utf8("x") }]);
		await expect(readAttachment(clientFor(noNetwork()), asValidated(built.entries, []), 3)).rejects.toBeInstanceOf(RangeError);
	});
});
