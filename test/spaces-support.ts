// Loads tests/vectors/files/space.json and the three agents it is cast with (org-root-v1.json roots 0 to 2).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import type { PathKeyAttestation, SpaceVersionRow } from "../src/spaces/index.js";
import { kat, unhex } from "./crypto/kat-fixture.js";

export { unhex };
export const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

export interface ChainVersion {
	n: number;
	author_kid: string;
	key_epoch: number;
	kind: string;
	meta_json: string;
	version_aad: string;
	meta_nonce: string;
	wrap_nonce: string;
	file_key: string | null;
	signing_input: string;
	row: VectorRow;
}

/** A vector row: the generator names the live state `active`. */
export type VectorRow = Omit<SpaceVersionRow, "state"> & { state: string };

export interface Listing {
	id: string;
	rows: VectorRow[];
	high_water: { n: number; version_hash: string } | null;
	notices: { n: number; version_hash: string }[];
	unknown_kids: string[];
	expect: { alarm: string | null; statuses: { n: number; status: string }[] | null; current_n: number | null };
}

export interface EnvelopeVector {
	id: string;
	history: string;
	floor: number;
	sender_kid: string;
	recipient_agent_id: string;
	reader_agent_id: string;
	max_epoch: number;
	plaintext: { space_id: string; max_epoch: number; path_key: string; epochs: { epoch: number; key: string }[] };
	ephemeral_sk: string;
	kem_msg: string;
	seal_aad: string;
	signing_input: string;
	sealed: string;
	signature: string;
	/** The stored `path_key_commitment` (hex), or null when the server stored none. */
	stored_path_key_commitment: string | null;
	max_epoch_rotator_kid: string;
	/** Rotator kids missing from the key directory. */
	unknown_kids: string[];
	/** The stored signature of the `max_epoch` row (hex). */
	max_epoch_signature: string;
	expect: string;
}

/** An envelope whose plaintext bytes are not an envelope body; sealed exactly as given. */
export interface PlaintextRefusal extends Omit<EnvelopeVector, "plaintext" | "expect"> {
	plaintext_hex: string;
	expect: string;
}

export interface MetaReaderCase {
	id: string;
	meta_json: string;
	nonce: string;
	enc_meta: string;
	expect: "accept" | "space_meta_mismatch";
}

export interface SpaceVectors {
	space_id: string;
	agents: Record<"a" | "b" | "c", { agent_id: string; kid: string; ed25519_pk: string }>;
	paths: {
		accept: { input: string; path: string }[];
		reject: { input: string; problem: string }[];
		path_key: string;
		tags: { path: string; tag: string }[];
		binding: { entry_tag: string; meta_path: string; expect: string }[];
	};
	epochs: {
		epoch: number;
		epoch_key: string;
		meta_key: string;
		wrap_key: string;
		key_commitment: string;
		path_key_commitment: string;
		rotator_kid: string;
		signing_input: string;
		signature: string;
	}[];
	path_key_commitment: { path_key: string; commitment: string };
	envelopes: EnvelopeVector[];
	envelope_plaintext_refusals: PlaintextRefusal[];
	meta_reader: { slot: { path_tag: string; n: number; key_epoch: number }; cases: MetaReaderCase[] };
	chain: {
		entry: { path: string; path_tag: string };
		versions: ChainVersion[];
		bad_head: { forged_row: VectorRow; versions: ChainVersion[] };
		listings: Listing[];
	};
}

export const vectors: SpaceVectors = JSON.parse(
	readFileSync(fileURLToPath(new URL("../../tests/vectors/files/space.json", import.meta.url)), "utf8"),
);

export interface Cast {
	id: string;
	kid: string;
	edSeed: Uint8Array;
	edPk: Uint8Array;
	x25519Pk: Uint8Array;
	x25519Sk: Uint8Array;
	mlKemPk: Uint8Array;
	mlKemSk: Uint8Array;
}

function castOf(rootIndex: number): Cast {
	const agent = kat.roots.roots[rootIndex].agents[0];
	const keys = agent.gens[0];
	return {
		id: agent.id,
		kid: `rine:${agent.id}#0`,
		edSeed: unhex(keys.ed25519.seed),
		edPk: unhex(keys.ed25519.pk),
		x25519Pk: unhex(keys.x25519.pk),
		x25519Sk: unhex(keys.x25519.sk),
		mlKemPk: unhex(keys.ml_kem_768.pk),
		mlKemSk: ml_kem768.keygen(unhex(keys.ml_kem_768.seed)).secretKey,
	};
}

export const cast = { a: castOf(0), b: castOf(1), c: castOf(2) };
export const castList: Cast[] = [cast.a, cast.b, cast.c];

/**
 * What a reader holds for an envelope's `max_epoch`: the stored path key commitment, that epoch's
 * stored signature and its rotator's key. Undefined when the server stored no commitment or the
 * rotator's key is gone from the directory, as `openEnvelope` takes it.
 */
export function attestationOf(
	vector: Pick<
		EnvelopeVector,
		"max_epoch" | "stored_path_key_commitment" | "max_epoch_rotator_kid" | "unknown_kids" | "max_epoch_signature"
	>,
): PathKeyAttestation | undefined {
	const rotator = castList.find((agent) => agent.kid === vector.max_epoch_rotator_kid)!;
	if (vector.stored_path_key_commitment === null || vector.unknown_kids.includes(rotator.kid)) return undefined;
	return {
		pathKeyCommitment: unhex(vector.stored_path_key_commitment),
		signature: unhex(vector.max_epoch_signature),
		rotatorSigningPk: rotator.edPk,
	};
}

export const toRow =(row: VectorRow): SpaceVersionRow => ({
	...row,
	state: (row.state === "active" ? "live" : row.state) as SpaceVersionRow["state"],
});
