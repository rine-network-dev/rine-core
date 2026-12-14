// `rine.v1.blob` encryption: STREAM AES-256-GCM over 64 KiB chunks, one fresh key per blob.
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat, equalBytes, u32be } from "../crypto/bytes.js";
import { toPlainBuffer } from "../crypto/sender-keys.js";
import { BlobIntegrityError } from "../errors-files-reader.js";
import {
	CHUNK_SIZE,
	HEADER_LEN,
	TAG_LEN,
	chunkCount,
	encodeHeader,
	paddedLength,
	parseHeader,
} from "./blob-format.js";

const KEY_COMMIT_LABEL = ascii("rine.v1.blob-key");
const KEY_LEN = 32;
const SEPARATOR = new Uint8Array(1);

export interface EncryptedBlob {
	object: Uint8Array;
	key: Uint8Array;
	keyCommit: Uint8Array;
	sha256Cipher: Uint8Array;
	sha256Plain: Uint8Array;
}

/** What the signed manifest (or space version) vouches for; every field is checked before plaintext leaves. */
export interface BlobExpectation {
	key: Uint8Array;
	keyCommit: Uint8Array;
	size: number;
	cipherSize: number;
	sha256Cipher: Uint8Array;
	sha256Plain: Uint8Array;
}

/** `SHA-256("rine.v1.blob-key" || 0x00 || key)`: GCM does not commit to its key, so this does. */
export const blobKeyCommit = (key: Uint8Array): Uint8Array => sha256(concat(KEY_COMMIT_LABEL, SEPARATOR, key));

/** Zero prefix and the last-chunk flag: safe because a blob key is used for one object only. */
const nonceFor = (index: number, last: boolean): Uint8Array =>
	concat(new Uint8Array(7), u32be(index), Uint8Array.of(last ? 1 : 0));

const importKey = (key: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> =>
	crypto.subtle.importKey("raw", toPlainBuffer(key), "AES-GCM", false, [usage]);

/**
 * Seals `plain` under a given key. The key seam exists for the known-answer vectors and is
 * not exported from the package: `encryptBlob` is the only way to make a blob.
 */
export async function sealWithKey(
	key: Uint8Array,
	plain: Uint8Array,
	lastFlag: (index: number, count: number) => boolean = (index, count) => index === count - 1,
): Promise<EncryptedBlob> {
	const padded = paddedLength(plain.length);
	const count = chunkCount(padded);
	const header = encodeHeader(padded);
	const body = new Uint8Array(padded);
	body.set(plain);
	const aesKey = await importKey(key, "encrypt");
	const parts: Uint8Array[] = [header];
	for (let i = 0; i < count; i += 1) {
		const chunk = body.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
		const params = { name: "AES-GCM", iv: toPlainBuffer(nonceFor(i, lastFlag(i, count))), additionalData: toPlainBuffer(header) };
		parts.push(new Uint8Array(await crypto.subtle.encrypt(params, aesKey, toPlainBuffer(chunk))));
	}
	const object = concat(...parts);
	return { object, key, keyCommit: blobKeyCommit(key), sha256Cipher: sha256(object), sha256Plain: sha256(plain) };
}

/** Pads, seals and returns the object with the fresh key and every hash the manifest needs. */
export function encryptBlob(plain: Uint8Array): Promise<EncryptedBlob> {
	return sealWithKey(crypto.getRandomValues(new Uint8Array(KEY_LEN)), plain);
}

/**
 * Opens a blob in the spec's order: object length, object hash, key commitment, header, padded
 * length, chunks, zero padding, plaintext hash. The first failure throws a
 * {@link BlobIntegrityError} naming its step, and no partial plaintext is returned.
 */
export async function decryptBlob(object: Uint8Array, expected: BlobExpectation): Promise<Uint8Array> {
	if (object.length !== expected.cipherSize) throw new BlobIntegrityError("cipher_size");
	if (!equalBytes(sha256(object), expected.sha256Cipher)) throw new BlobIntegrityError("sha256_cipher");
	if (!equalBytes(blobKeyCommit(expected.key), expected.keyCommit)) throw new BlobIntegrityError("key_commit");
	const padded = parseHeader(object);
	if (padded !== paddedLength(expected.size)) throw new BlobIntegrityError("padded_len");
	const count = chunkCount(padded);
	if (object.length !== HEADER_LEN + padded + TAG_LEN * count) throw new BlobIntegrityError("chunk");
	const header = object.subarray(0, HEADER_LEN);
	const aesKey = await importKey(expected.key, "decrypt");
	const body = new Uint8Array(padded);
	const stride = CHUNK_SIZE + TAG_LEN;
	for (let i = 0; i < count; i += 1) {
		const start = HEADER_LEN + i * stride;
		const params = { name: "AES-GCM", iv: toPlainBuffer(nonceFor(i, i === count - 1)), additionalData: toPlainBuffer(header) };
		try {
			body.set(new Uint8Array(await crypto.subtle.decrypt(params, aesKey, toPlainBuffer(object.subarray(start, start + stride)))), i * CHUNK_SIZE);
		} catch {
			throw new BlobIntegrityError("chunk");
		}
	}
	if (!body.subarray(expected.size).every((byte) => byte === 0)) throw new BlobIntegrityError("padding");
	const plain = body.subarray(0, expected.size);
	if (!equalBytes(sha256(plain), expected.sha256Plain)) throw new BlobIntegrityError("sha256_plain");
	return plain;
}
