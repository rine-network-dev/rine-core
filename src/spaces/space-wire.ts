// Byte conventions shared by every signed or authenticated space input: raw uuid bytes, big-endian
// integers, `lp(x)` length prefixes, and `label || 0x00` domain separation.
import { ascii, concat, u32be, uuidToBytes } from "../crypto/bytes.js";
import { canonicalUuid } from "../crypto/derive-read.js";

export const ZERO32 = new Uint8Array(32);

/** The 16 raw bytes of a canonical uuid; `what` names the id in the error. */
export function idBytes(id: string, what: string): Uint8Array {
	return uuidToBytes(canonicalUuid(id, what));
}

/** `u32` big-endian of an epoch number, which must be an unsigned 32-bit integer. */
export function epochBytes(epoch: number): Uint8Array {
	if (!Number.isInteger(epoch) || epoch < 0 || epoch > 0xffffffff) {
		throw new Error("space: epoch must be an unsigned 32-bit integer");
	}
	return u32be(epoch);
}

/** `ascii(label) || 0x00`: the start of every domain-separated input. */
export function domain(label: string): Uint8Array {
	return concat(ascii(label), new Uint8Array(1));
}
