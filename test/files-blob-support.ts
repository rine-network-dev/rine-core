// Helpers the blob vectors share: their deterministic bytes.
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat, u32be } from "../src/crypto/bytes.js";

/** The vectors' deterministic bytes: SHA-256(label || 0x00 || u32be(counter)), concatenated and cut. */
export function detBytes(label: string, length: number): Uint8Array {
	const blocks: Uint8Array[] = [];
	for (let counter = 0; blocks.length * 32 < length; counter += 1) {
		blocks.push(sha256(concat(ascii(label), new Uint8Array(1), u32be(counter))));
	}
	return concat(...blocks).slice(0, length);
}
