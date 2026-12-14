// What a reader makes of bytes a member sealed: the path key commitment, an envelope body that is
// not an envelope, and an enc_meta that opens but breaks the meta rules (space.json).
import { describe, expect, it } from "vitest";
import { ascii } from "../src/crypto/bytes.js";
import { sealHybridWith } from "../src/crypto/hybrid.js";
import {
	type PathKeyAttestation,
	SpaceEnvelopeError,
	SpaceMetaMismatchError,
	envelopeSealContext,
	envelopeSigningInput,
	epochSubkeys,
	openEnvelope,
	openMeta,
	pathKeyAttested,
	pathKeyCommitment,
	signEnvelope,
} from "../src/spaces/index.js";
import { sealGcmWith, versionAad } from "../src/spaces/space-aead.js";
import { attestationOf, castList, hexOf, unhex, vectors } from "./spaces-support.js";

const spaceId = vectors.space_id;
const pathKey = unhex(vectors.paths.path_key);
const byId = (id: string) => castList.find((agent) => agent.id === id)!;
const byKid = (kid: string) => castList.find((agent) => agent.kid === kid)!;

describe("path key commitment", () => {
	const vector = vectors.path_key_commitment;
	const last = vectors.epochs.at(-1)!;
	const attestation: PathKeyAttestation = {
		pathKeyCommitment: unhex(vector.commitment),
		signature: unhex(last.signature),
		rotatorSigningPk: byKid(last.rotator_kid).edPk,
	};
	const epochCommitment = unhex(last.key_commitment);
	const attested = (key: Uint8Array, over: Partial<PathKeyAttestation> = {}) =>
		pathKeyAttested(key, spaceId, last.epoch, epochCommitment, { ...attestation, ...over });

	it("rebuilds the commitment and attests it under the newest epoch's signature", () => {
		expect(hexOf(pathKeyCommitment(pathKey, spaceId))).toBe(vector.commitment);
		expect(attested(pathKey)).toBe(true);
	});

	it("does not attest another path key", () => {
		expect(attested(new Uint8Array(32).fill(7))).toBe(false);
	});

	it("does not attest a commitment the epoch signature does not cover", () => {
		const other = pathKeyCommitment(new Uint8Array(32).fill(7), spaceId);
		expect(attested(new Uint8Array(32).fill(7), { pathKeyCommitment: other })).toBe(false);
	});

	it("does not attest under a signature by another agent", () => {
		const stranger = castList.find((agent) => agent.kid !== last.rotator_kid)!;
		expect(attested(pathKey, { rotatorSigningPk: stranger.edPk })).toBe(false);
	});
});

describe.each(vectors.envelope_plaintext_refusals)("envelope body $id", (vector) => {
	const recipient = byId(vector.recipient_agent_id);
	const sender = byKid(vector.sender_kid);
	const commitments = new Map(vectors.epochs.map((e) => [e.epoch, unhex(e.key_commitment)]));

	it("is sealed and signed byte for byte as given", () => {
		const ctx = envelopeSealContext(spaceId, recipient.id, vector.max_epoch);
		const sealed = sealHybridWith(
			recipient.x25519Pk,
			recipient.mlKemPk,
			unhex(vector.plaintext_hex),
			ctx,
			unhex(vector.ephemeral_sk),
			unhex(vector.kem_msg),
		);
		expect(hexOf(sealed)).toBe(vector.sealed);
		expect(hexOf(envelopeSigningInput(spaceId, recipient.id, vector.max_epoch, sealed))).toBe(vector.signing_input);
		expect(hexOf(signEnvelope(sender.edSeed, spaceId, recipient.id, vector.max_epoch, sealed))).toBe(vector.signature);
	});

	it(`is refused as ${vector.expect}`, () => {
		const reader = byId(vector.reader_agent_id);
		const open = () =>
			openEnvelope({
				spaceId,
				recipient: { agentId: reader.id, x25519Sk: reader.x25519Sk, mlKemSk: reader.mlKemSk },
				senderSigningPk: sender.edPk,
				sealed: unhex(vector.sealed),
				signature: unhex(vector.signature),
				maxEpoch: vector.max_epoch,
				floor: vector.floor,
				commitmentOf: (epoch) => commitments.get(epoch),
				pathKeyAttestation: attestationOf(vector),
			});
		expect(open).toThrow(SpaceEnvelopeError);
		try {
			open();
		} catch (error) {
			expect((error as SpaceEnvelopeError).reason).toBe(vector.expect);
		}
	});
});

describe.each(vectors.meta_reader.cases)("meta $id", (vector) => {
	const { slot } = vectors.meta_reader;
	const { metaKey } = epochSubkeys(unhex(vectors.epochs[slot.key_epoch]!.epoch_key), spaceId);
	const versionSlot = { spaceId, pathTag: slot.path_tag, n: slot.n, keyEpoch: slot.key_epoch };

	it("is sealed byte for byte as given", () => {
		const aad = versionAad(spaceId, slot.path_tag, slot.n, slot.key_epoch);
		const sealed = sealGcmWith(metaKey, unhex(vector.nonce), ascii(vector.meta_json), aad);
		expect(hexOf(sealed)).toBe(vector.enc_meta);
	});

	it(`is read as ${vector.expect}`, () => {
		const open = () => openMeta(metaKey, pathKey, unhex(vector.enc_meta), versionSlot);
		if (vector.expect === "accept") {
			expect(open).not.toThrow();
			return;
		}
		expect(open).toThrow(SpaceMetaMismatchError);
	});
});
