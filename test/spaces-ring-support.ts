// A small space for the ring tests: agent a is the caller, b and c are its peers, and the server's
// answers (`SpaceKeysRead`) are built from keys the test holds.
import { toBase64Url } from "../src/crypto/keys.js";
import {
	type EnvelopeCandidate,
	type RingContext,
	type RingDirectory,
	type RingSelf,
	type SpaceKeysRead,
	MemorySpaceState,
	keyCommitment,
	pathKeyCommitment,
	sealEnvelope,
	signEpoch,
} from "../src/spaces/index.js";
import { API, type Fake, clientFor, fakeFetch } from "./files-blob-api-support.js";
import { type Cast, cast, castList, vectors } from "./spaces-support.js";

export const spaceId = vectors.space_id;
export const groupId = "6f2c1b4e-9a3d-4c58-8b1e-2d7f5a9c0e11";
export const GROUP_API = `${API}/groups/${groupId}/space`;
export const ENC_KID = "enc-kid-0";

export const pathKey = new Uint8Array(32).fill(7);
export const epochKey = (epoch: number): Uint8Array => new Uint8Array(32).fill(100 + epoch);
const b64 = toBase64Url;

export const self: RingSelf = {
	agentId: cast.a.id,
	signingKid: cast.a.kid,
	signingSeed: cast.a.edSeed,
	encKid: ENC_KID,
	encryptionPublic: { x25519Pk: cast.a.x25519Pk, mlKemPk: cast.a.mlKemPk },
	encryptionSecrets: (kid) =>
		kid === ENC_KID ? { x25519Sk: cast.a.x25519Sk, mlKemSk: cast.a.mlKemSk } : undefined,
};

export function directoryOf(known: readonly Cast[] = castList): RingDirectory {
	return {
		signingKey: async (kid) => known.find((agent) => agent.kid === kid)?.edPk,
		recipientKeys: async (agentId) => {
			const peer = known.find((agent) => agent.id === agentId) ?? known[0];
			return peer && { kid: ENC_KID, x25519Pk: peer.x25519Pk, mlKemPk: peer.mlKemPk };
		},
	};
}

/** The contents an envelope of epoch `maxEpoch` carries, with `epochs` replaced by `keys` when given. */
function contentsOf(maxEpoch: number, keys: Map<number, Uint8Array>) {
	return {
		spaceId,
		maxEpoch,
		pathKey,
		epochs: [...keys].map(([epoch, key]) => ({ epoch, key })),
	};
}

export const honestKeys = (maxEpoch: number): Map<number, Uint8Array> =>
	new Map(Array.from({ length: maxEpoch + 1 }, (_, epoch) => [epoch, epochKey(epoch)]));

/** An envelope from `sender` to agent a, signed by `signer` (the sender's own key unless forged). */
export function candidate(
	sender: Cast,
	maxEpoch: number,
	options: { keys?: Map<number, Uint8Array>; signer?: Cast; signedEpoch?: number } = {},
): EnvelopeCandidate {
	const keys = options.keys ?? honestKeys(maxEpoch);
	const { sealed, signature } = sealEnvelope(
		contentsOf(options.signedEpoch ?? maxEpoch, keys),
		{ agentId: cast.a.id, x25519Pk: cast.a.x25519Pk, mlKemPk: cast.a.mlKemPk },
		(options.signer ?? sender).edSeed,
	);
	return {
		sender_agent_id: sender.id,
		sender_kid: sender.kid,
		recipient_enc_kid: ENC_KID,
		max_epoch: maxEpoch,
		sealed: b64(sealed),
		signature: b64(signature),
		created_at: "2026-12-01T00:00:00Z",
	};
}

/** The keys read of a space at `newest`, every epoch rotated by agent b. */
export function keysRead(newest: number, extra: Partial<SpaceKeysRead> = {}): SpaceKeysRead {
	const pathCommitment = pathKeyCommitment(pathKey, spaceId);
	return {
		epochs: Array.from({ length: newest + 1 }, (_, epoch) => {
			const commitment = keyCommitment(epochKey(epoch), spaceId, epoch);
			return {
				epoch,
				key_commitment: b64(commitment),
				rotator_agent_id: cast.b.id,
				rotator_kid: cast.b.kid,
				signature: b64(signEpoch(cast.b.edSeed, spaceId, epoch, commitment, pathCommitment)),
				created_at: "2026-12-01T00:00:00Z",
			};
		}),
		path_key_commitment: b64(pathCommitment),
		my_envelopes: [],
		my_floor: 0,
		pending: [],
		rotation_due: false,
		...extra,
	};
}

export interface Harness {
	fake: Fake;
	ctx: RingContext;
	state: MemorySpaceState;
}

/** A context over a fake API answering `answers`, with an empty in-memory state. */
export function harness(answers: Parameters<typeof fakeFetch>[0], directory = directoryOf()): Harness {
	const fake = fakeFetch(answers);
	const state = new MemorySpaceState();
	return {
		fake,
		state,
		ctx: { http: clientFor(fake), spaceId, groupId, self, directory, state },
	};
}

export const rejectCalls = (fake: Fake) =>
	fake.requests.filter((request) => request.url === `${GROUP_API}/keys/envelopes/reject`);
