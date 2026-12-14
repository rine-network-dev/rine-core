// The blob negatives are not opaque blobs: each is a named mutation of a sealed object, and a
// consumer must be able to rebuild it byte for byte (blob.json `objects`).
import { createCipheriv } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { concat, u32be } from "../src/crypto/bytes.js";
import { CHUNK_SIZE, HEADER_LEN, TAG_LEN, encodeHeader, paddedLength } from "../src/files/index.js";
import { detBytes } from "./files-blob-support.js";
import { loadVector } from "./files-local-support.js";

const blob = loadVector<{ objects: Record<string, string>; negatives: { id: string; object: string }[] }>("blob.json", "files");
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

const keyA = detBytes("rine-files-kat-blob-key-neg-a", 32);
const keyB = detBytes("rine-files-kat-blob-key-neg-b", 32);
const one = detBytes("rine-files-kat-neg-plain-1", 100);
const two = detBytes("rine-files-kat-neg-plain-2", 65537);

type LastFlag = (index: number, count: number) => boolean;
const lastChunk: LastFlag = (index, count) => index === count - 1;

const padded = (plain: Uint8Array, length = paddedLength(plain.length)): Uint8Array => {
	const out = new Uint8Array(length);
	out.set(plain);
	return out;
};

/** The header of `plain`, bent at the named bytes. */
const header = (plain: Uint8Array, bend: Record<number, number> = {}): Uint8Array => {
	const out = Uint8Array.from(encodeHeader(paddedLength(plain.length)));
	for (const [at, value] of Object.entries(bend)) out[Number(at)] = value;
	return out;
};

/** STREAM AES-256-GCM over whole chunks, bound to `head`; `lastFlag` is the seam a negative bends. */
function seal(key: Uint8Array, head: Uint8Array, body: Uint8Array, lastFlag: LastFlag = lastChunk): Uint8Array {
	const count = body.length / CHUNK_SIZE;
	const parts: Uint8Array[] = [head];
	for (let i = 0; i < count; i += 1) {
		const nonce = concat(new Uint8Array(7), u32be(i), Uint8Array.of(lastFlag(i, count) ? 1 : 0));
		const cipher = createCipheriv("aes-256-gcm", key, nonce);
		cipher.setAAD(head);
		parts.push(new Uint8Array(cipher.update(body.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE))));
		cipher.final();
		parts.push(new Uint8Array(cipher.getAuthTag()));
	}
	return concat(...parts);
}

const sealed = (plain: Uint8Array, key = keyA): Uint8Array => seal(key, header(plain), padded(plain));
const valid = sealed(one);
const validTwo = sealed(two);
const flipped = Uint8Array.from(valid, (byte, at) => (at === valid.length - 1 ? byte ^ 1 : byte));
const dirty = padded(one);
dirty[one.length] = 1;

const objects: Record<string, Uint8Array> = {
	cipher_size_mismatch: valid,
	sha256_cipher_mismatch: flipped,
	key_commit_mismatch: valid,
	wrong_key_valid_structure: valid,
	bad_magic: seal(keyA, header(one, { 0: 0x52, 1: 0x4e, 2: 0x58 }), padded(one)),
	bad_version: seal(keyA, header(one, { 3: 2 }), padded(one)),
	bad_chunk_log2: seal(keyA, header(one, { 4: 15 }), padded(one)),
	reserved_byte_set: seal(keyA, header(one, { 5: 1 }), padded(one)),
	reserved_tail_set: seal(keyA, header(one, { 31: 1 }), padded(one)),
	padded_len_not_pad_of_size: seal(keyA, encodeHeader(2 * CHUNK_SIZE), padded(one, 2 * CHUNK_SIZE)),
	size_exceeds_padded_len: valid,
	truncated_at_chunk_boundary: validTwo.subarray(0, HEADER_LEN + CHUNK_SIZE + TAG_LEN),
	last_flag_missing: seal(keyA, header(one), padded(one), () => false),
	last_flag_early: seal(keyA, header(two), padded(two), (index) => index === 0),
	flipped_tag: flipped,
	trailing_bytes: concat(valid, new Uint8Array(16)),
	nonzero_padding: seal(keyA, header(one), dirty),
	sha256_plain_mismatch: valid,
};

describe("blob negatives", () => {
	it("test_negatives_everyIdHasARecipe", () => {
		expect(blob.negatives.map((negative) => negative.id).sort()).toEqual(Object.keys(objects).sort());
	});

	it.each(blob.negatives)("test_negativeObject_rebuiltFromItsMutation_matchesVector: $id", ({ id, object }) => {
		const rebuilt = objects[id]!;
		expect(hex(sha256(rebuilt))).toBe(object);
		expect(hex(rebuilt)).toBe(blob.objects[object]);
	});

	it("test_sealing_underAnotherKey_changesTheObject", () => {
		expect(hex(sealed(one, keyB))).not.toBe(hex(valid));
	});
});
