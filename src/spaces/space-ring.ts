// The key ring of one space: the fixed path key and every epoch key this agent holds, and what the
// ring code needs from its caller (the agent's own keys, a key directory, a state store).
import { fromBase64Url, toBase64Url } from "../crypto/keys.js";
import { hasExactKeys, isB64u32, isCount, isObject } from "../files/manifest-fields.js";
import type { HttpClient } from "../http.js";
import type { SpaceApiOptions } from "./space-api.js";
import type { EnvelopeContents } from "./space-envelope.js";
import type { RingRecord, SpaceStateStore } from "./space-state.js";

const U32_MAX = 0xffff_ffff;
const RING_KEYS = ["path_key", "epochs"];
const EPOCH_KEYS = ["epoch", "key"];

/** Every secret this agent holds for one encryption key generation. */
export interface EncryptionSecrets {
	x25519Sk: Uint8Array;
	mlKemSk: Uint8Array;
}

/** The calling agent: what it signs with and which encryption keys it can open envelopes with. */
export interface RingSelf {
	agentId: string;
	/** The kid of the signing key in use, `rine:<agent id>#<key gen>`. */
	signingKid: string;
	signingSeed: Uint8Array;
	/** The kid of the encryption keys other members seal to now. */
	encKid: string;
	/** The public half of the current encryption keys, for the envelope an agent seals to itself. */
	encryptionPublic: { x25519Pk: Uint8Array; mlKemPk: Uint8Array };
	/** The secrets of an encryption kid, current or retired; undefined when this agent holds none. */
	encryptionSecrets(kid: string): EncryptionSecrets | undefined;
}

/** A peer's current encryption keys and the kid they carry. */
export interface RingRecipient {
	kid: string;
	x25519Pk: Uint8Array;
	mlKemPk: Uint8Array;
}

/** Where the ring code learns other agents' public keys. Implementations verify the key chain first. */
export interface RingDirectory {
	/**
	 * The signing public key a kid names, or undefined when it cannot be found, is not valid for
	 * `signedAt` (a generation superseded or revoked earlier) or its chain does not verify. A
	 * transport failure throws: it says nothing about the key.
	 */
	signingKey(kid: string, signedAt?: string): Promise<Uint8Array | undefined>;
	/** A recipient's current encryption keys, or undefined when they cannot be trusted. */
	recipientKeys(agentId: string): Promise<RingRecipient | undefined>;
}

export interface RingContext extends SpaceApiOptions {
	http: HttpClient;
	spaceId: string;
	groupId: string;
	self: RingSelf;
	directory: RingDirectory;
	state: SpaceStateStore;
}

/** The path key and the epoch keys this agent holds, none below its floor. */
export interface SpaceRing {
	pathKey: Uint8Array;
	epochs: ReadonlyMap<number, Uint8Array>;
}

/** The newest epoch the ring holds, or undefined for an empty one. */
export function newestHeld(ring: SpaceRing): number | undefined {
	let newest: number | undefined;
	for (const epoch of ring.epochs.keys()) {
		if (newest === undefined || epoch > newest) newest = epoch;
	}
	return newest;
}

/** The ring as an envelope body of epoch `maxEpoch`: every epoch the ring holds up to and including it, from `floor`. */
export function ringContents(
	spaceId: string,
	ring: SpaceRing,
	maxEpoch: number,
	floor = 0,
): EnvelopeContents {
	const epochs = [...ring.epochs]
		.filter(([epoch]) => epoch >= floor && epoch <= maxEpoch)
		.sort(([a], [b]) => a - b)
		.map(([epoch, key]) => ({ epoch, key }));
	return { spaceId, maxEpoch, pathKey: ring.pathKey, epochs };
}

/** `ring` with `more` epochs added; an epoch already held keeps its key. */
export function withEpochs(
	ring: SpaceRing,
	more: readonly { epoch: number; key: Uint8Array }[],
	pathKey: Uint8Array = ring.pathKey,
): SpaceRing {
	const epochs = new Map(ring.epochs);
	for (const { epoch, key } of more) if (!epochs.has(epoch)) epochs.set(epoch, key);
	return { pathKey, epochs };
}

export function ringToRecord(ring: SpaceRing): RingRecord {
	return {
		path_key: toBase64Url(ring.pathKey),
		epochs: [...ring.epochs]
			.sort(([a], [b]) => a - b)
			.map(([epoch, key]) => ({ epoch, key: toBase64Url(key) })),
	};
}

/** The cached ring, or undefined when the record is not exactly a ring this module wrote. */
export function ringFromRecord(record: RingRecord | undefined): SpaceRing | undefined {
	if (record === undefined || !hasExactKeys(record, RING_KEYS)) return undefined;
	if (!isB64u32(record.path_key) || !Array.isArray(record.epochs)) return undefined;
	const epochs = new Map<number, Uint8Array>();
	for (const entry of record.epochs) {
		const valid =
			isObject(entry) &&
			hasExactKeys(entry, EPOCH_KEYS) &&
			isCount(entry.epoch) &&
			entry.epoch <= U32_MAX &&
			isB64u32(entry.key);
		if (!valid) return undefined;
		epochs.set(entry.epoch as number, fromBase64Url(entry.key as string));
	}
	return { pathKey: fromBase64Url(record.path_key), epochs };
}
