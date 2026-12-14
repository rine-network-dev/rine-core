// The AES-256-GCM sealing both `enc_meta` and `wrapped_file_key` use: `nonce(12) || ciphertext || tag(16)`
// under the version AAD, which binds a sealed value to its space, entry, `n` and epoch.
import { createCipheriv, createDecipheriv } from "node:crypto";
import { ascii, concat, lp, u64be } from "../crypto/bytes.js";
import { domain, epochBytes, idBytes } from "./space-wire.js";

export const NONCE_SIZE = 12;
export const TAG_SIZE = 16;
const VERSION_AAD_DOMAIN = domain("rine.v1.space-version");

/** `"rine.v1.space-version" || 0x00 || space_id || lp(ASCII(path_tag)) || u64(n) || u32(key_epoch)`. */
export function versionAad(
	spaceId: string,
	pathTag: string,
	n: number,
	keyEpoch: number,
): Uint8Array {
	if (!Number.isSafeInteger(n) || n < 1)
		throw new Error("space: version number must be a positive integer");
	return concat(
		VERSION_AAD_DOMAIN,
		idBytes(spaceId, "space id"),
		lp(ascii(pathTag)),
		u64be(n),
		epochBytes(keyEpoch),
	);
}

/** Seal with a caller-supplied nonce (test seam for the vectors; a nonce must never repeat under one key). */
export function sealGcmWith(
	key: Uint8Array,
	nonce: Uint8Array,
	plaintext: Uint8Array,
	aad: Uint8Array,
): Uint8Array {
	if (nonce.length !== NONCE_SIZE)
		throw new Error("space: GCM nonce must be 12 bytes");
	const cipher = createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(aad);
	return concat(
		nonce,
		new Uint8Array(cipher.update(plaintext)),
		new Uint8Array(cipher.final()),
		new Uint8Array(cipher.getAuthTag()),
	);
}

export function sealGcm(
	key: Uint8Array,
	plaintext: Uint8Array,
	aad: Uint8Array,
): Uint8Array {
	return sealGcmWith(
		key,
		crypto.getRandomValues(new Uint8Array(NONCE_SIZE)),
		plaintext,
		aad,
	);
}

/** The plaintext of `nonce || ciphertext || tag`, or null when it does not authenticate under `key` and `aad`. */
export function openGcm(
	key: Uint8Array,
	sealed: Uint8Array,
	aad: Uint8Array,
): Uint8Array | null {
	if (sealed.length < NONCE_SIZE + TAG_SIZE) return null;
	try {
		const decipher = createDecipheriv(
			"aes-256-gcm",
			key,
			sealed.subarray(0, NONCE_SIZE),
		);
		decipher.setAAD(aad);
		decipher.setAuthTag(sealed.subarray(sealed.length - TAG_SIZE));
		return concat(
			new Uint8Array(
				decipher.update(sealed.subarray(NONCE_SIZE, sealed.length - TAG_SIZE)),
			),
			new Uint8Array(decipher.final()),
		);
	} catch {
		return null;
	}
}
