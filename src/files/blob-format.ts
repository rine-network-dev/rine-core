// The `rine.v1.blob` object layout: padding rule and the 32-byte cleartext header.
import { ascii, equalBytes } from "../crypto/bytes.js";
import { BlobIntegrityError } from "../errors-files-reader.js";

export const CHUNK_LOG2 = 16;
export const CHUNK_SIZE = 2 ** CHUNK_LOG2;
export const HEADER_LEN = 32;
export const TAG_LEN = 16;
export const FORMAT_VERSION = 0x01;
const MAGIC = ascii("RNB");
const SMALL_PAD_LIMIT = 1_048_576;
const PADDED_LEN_OFFSET = 8;
const RESERVED_TAIL = 16;

/** Plaintext length `p` rounded up to its padding bucket; an empty file still takes one chunk. */
export function paddedLength(p: number): number {
	if (p <= SMALL_PAD_LIMIT) return Math.max(1, Math.ceil(p / CHUNK_SIZE)) * CHUNK_SIZE;
	let exponent = 20;
	while (2 ** (exponent + 1) <= p) exponent += 1;
	const step = 2 ** (exponent - 4);
	return Math.ceil(p / step) * step;
}

export const chunkCount = (padded: number): number => padded / CHUNK_SIZE;

/** The stored object's length for a plaintext of `size` bytes. */
export const cipherSizeFor = (size: number): number => {
	const padded = paddedLength(size);
	return HEADER_LEN + padded + TAG_LEN * chunkCount(padded);
};

export function encodeHeader(padded: number): Uint8Array {
	const header = new Uint8Array(HEADER_LEN);
	header.set(MAGIC, 0);
	header[3] = FORMAT_VERSION;
	header[4] = CHUNK_LOG2;
	new DataView(header.buffer).setBigUint64(PADDED_LEN_OFFSET, BigInt(padded));
	return header;
}

/** The padded length a header carries; any other magic, version, chunk size or reserved byte fails at `header`. */
export function parseHeader(object: Uint8Array): number {
	const header = object.subarray(0, HEADER_LEN);
	const wellFormed =
		header.length === HEADER_LEN &&
		equalBytes(header.subarray(0, 3), MAGIC) &&
		header[3] === FORMAT_VERSION &&
		header[4] === CHUNK_LOG2 &&
		header.subarray(5, PADDED_LEN_OFFSET).every((byte) => byte === 0) &&
		header.subarray(PADDED_LEN_OFFSET + 8, PADDED_LEN_OFFSET + 8 + RESERVED_TAIL).every((byte) => byte === 0);
	if (!wellFormed) throw new BlobIntegrityError("header");
	const padded = new DataView(header.buffer, header.byteOffset).getBigUint64(PADDED_LEN_OFFSET);
	if (padded > BigInt(Number.MAX_SAFE_INTEGER)) throw new BlobIntegrityError("header");
	return Number(padded);
}
