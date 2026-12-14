import { describe, expect, it } from "vitest";
import { fromBase64Url } from "../src/crypto/keys.js";
import {
	BlobIntegrityError,
	type BlobIntegrityStep,
	CHUNK_SIZE,
	HEADER_LEN,
	TAG_LEN,
	blobKeyCommit,
	chunkCount,
	cipherSizeFor,
	decryptBlob,
	encodeHeader,
	encryptBlob,
	paddedLength,
	parseHeader,
} from "../src/files/index.js";
import { sealWithKey } from "../src/files/blob-crypto.js";
import { detBytes } from "./files-blob-support.js";
import { loadVector } from "./files-local-support.js";

interface Positive {
	id: string;
	plaintext: { label: string; size: number };
	key: string;
	key_commit: string;
	header: string;
	padded_len: number;
	chunk_count: number;
	cipher_size: number;
	sha256_plain: string;
	sha256_cipher: string;
	chunk_tags: string[];
	object?: string;
}
interface Negative {
	id: string;
	expect_step: BlobIntegrityStep;
	manifest: {
		size: number;
		cipher_size: number;
		sha256_cipher: string;
		key: string;
		key_commit: string;
		sha256_plain: string;
	};
	object: string;
}
const blob = loadVector<{ constants: { steps: string[] }; positives: Positive[]; objects: Record<string, string>; negatives: Negative[] }>(
	"blob.json",
	"files",
);
const padding = loadVector<{ cases: { size: number; padded_len: number; cipher_size: number }[] }>("padding.json", "files");

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const unhex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

describe("padding", () => {
	it.each(padding.cases)("test_paddedLength_matchesVector: $size", ({ size, padded_len, cipher_size }) => {
		expect(paddedLength(size)).toBe(padded_len);
		expect(cipherSizeFor(size)).toBe(cipher_size);
		expect(chunkCount(padded_len) * CHUNK_SIZE).toBe(padded_len);
	});
});

describe("header", () => {
	it("test_encodeHeader_everyPositive_matchesVector", () => {
		for (const positive of blob.positives) {
			expect(hex(encodeHeader(positive.padded_len))).toBe(positive.header);
			expect(parseHeader(unhex(positive.header))).toBe(positive.padded_len);
		}
	});

	it("test_parseHeader_shortInput_failsAtHeader", () => {
		expect(() => parseHeader(new Uint8Array(HEADER_LEN - 1))).toThrow(BlobIntegrityError);
	});
});

describe("known answers", () => {
	it.each(blob.positives)("test_sealWithKey_matchesVector: $id", async (positive) => {
		const plain = detBytes(positive.plaintext.label, positive.plaintext.size);
		const key = unhex(positive.key);
		const sealed = await sealWithKey(key, plain);
		expect(hex(sealed.keyCommit)).toBe(positive.key_commit);
		expect(hex(blobKeyCommit(key))).toBe(positive.key_commit);
		expect(sealed.object.length).toBe(positive.cipher_size);
		expect(hex(sealed.object.subarray(0, HEADER_LEN))).toBe(positive.header);
		expect(hex(sealed.sha256Plain)).toBe(positive.sha256_plain);
		expect(hex(sealed.sha256Cipher)).toBe(positive.sha256_cipher);
		const stride = CHUNK_SIZE + TAG_LEN;
		const tags = positive.chunk_tags.map((_, i) =>
			hex(sealed.object.subarray(HEADER_LEN + i * stride + CHUNK_SIZE, HEADER_LEN + (i + 1) * stride)),
		);
		expect(tags).toEqual(positive.chunk_tags);
		if (positive.object) expect(hex(sealed.object)).toBe(positive.object);

		const opened = await decryptBlob(sealed.object, {
			key,
			keyCommit: sealed.keyCommit,
			size: plain.length,
			cipherSize: positive.cipher_size,
			sha256Cipher: sealed.sha256Cipher,
			sha256Plain: sealed.sha256Plain,
		});
		expect(Buffer.from(opened).equals(Buffer.from(plain))).toBe(true);
	});
});

describe("refusals", () => {
	it("test_negatives_cover_everyIntegrityStep", () => {
		expect(new Set(blob.negatives.map((negative) => negative.expect_step))).toEqual(new Set(blob.constants.steps));
	});

	it.each(blob.negatives)("test_decryptBlob_failsAtNamedStep: $id ($expect_step)", async (negative) => {
		const { manifest } = negative;
		const object = unhex(blob.objects[negative.object] as string);
		const outcome = await decryptBlob(object, {
			key: fromBase64Url(manifest.key),
			keyCommit: fromBase64Url(manifest.key_commit),
			size: manifest.size,
			cipherSize: manifest.cipher_size,
			sha256Cipher: fromBase64Url(manifest.sha256_cipher),
			sha256Plain: fromBase64Url(manifest.sha256_plain),
		}).then(
			() => "accepted",
			(error: unknown) => (error instanceof BlobIntegrityError ? error.step : `other: ${String(error)}`),
		);
		expect(outcome).toBe(negative.expect_step);
	});
});

describe("encryptBlob", () => {
	it("test_encryptBlob_roundTrip_returnsPlaintext", async () => {
		const plain = detBytes("roundtrip", CHUNK_SIZE + 5);
		const sealed = await encryptBlob(plain);
		expect(sealed.object.length).toBe(cipherSizeFor(plain.length));
		const opened = await decryptBlob(sealed.object, {
			key: sealed.key,
			keyCommit: sealed.keyCommit,
			size: plain.length,
			cipherSize: sealed.object.length,
			sha256Cipher: sealed.sha256Cipher,
			sha256Plain: sealed.sha256Plain,
		});
		expect(Buffer.from(opened).equals(Buffer.from(plain))).toBe(true);
	});

	it("test_encryptBlob_twice_usesFreshKeys", async () => {
		const first = await encryptBlob(new Uint8Array(10));
		const second = await encryptBlob(new Uint8Array(10));
		expect(Buffer.from(first.key).equals(Buffer.from(second.key))).toBe(false);
		expect(first.key.length).toBe(32);
	});
});
