import { ed25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it } from "vitest";
import { sealHybridWith } from "../src/crypto/hybrid.js";
import { fromBase64Url } from "../src/crypto/keys.js";
import { sealContextAad } from "../src/crypto/seal-context.js";
import {
	type PathKeyAttestation,
	SpaceEnvelopeError,
	envelopePlaintext,
	envelopeSealContext,
	envelopeSigningInput,
	keyCommitment,
	openEnvelope,
	pathKeyCommitment,
	sealEnvelope,
	signEnvelope,
	signEpoch,
} from "../src/spaces/index.js";
import { type Cast, attestationOf, castList, hexOf, unhex, vectors } from "./spaces-support.js";

const spaceId = vectors.space_id;
const commitments = new Map(vectors.epochs.map((e) => [e.epoch, unhex(e.key_commitment)]));
const byId = (id: string): Cast => castList.find((agent) => agent.id === id)!;
const byKid = (kid: string): Cast => castList.find((agent) => agent.kid === kid)!;
const u32At = (hex: string, offsetBytes: number): number =>
	Buffer.from(hex, "hex").readUInt32BE(offsetBytes);
// "rine.v1.space-env-sig" || 0x00 || space_id(16) || recipient(16), then the u32 max_epoch.
const SIGNED_EPOCH_OFFSET = "rine.v1.space-env-sig".length + 1 + 32;

function contentsOf(vector: (typeof vectors.envelopes)[number]) {
	const { plaintext } = vector;
	return {
		spaceId,
		maxEpoch: plaintext.max_epoch,
		pathKey: fromBase64Url(plaintext.path_key),
		epochs: plaintext.epochs.map((e) => ({ epoch: e.epoch, key: fromBase64Url(e.key) })),
	};
}

describe.each(vectors.envelopes)("envelope $id", (vector) => {
	const recipient = byId(vector.recipient_agent_id);
	const sender = byKid(vector.sender_kid);
	const sealEpoch = u32At(vector.seal_aad, vector.seal_aad.length / 2 - 4);
	const signedEpoch = u32At(vector.signing_input, SIGNED_EPOCH_OFFSET);

	it("rebuilds the seal AAD, ciphertext, signing input and signature byte for byte", () => {
		const ctx = envelopeSealContext(spaceId, recipient.id, sealEpoch);
		expect(hexOf(sealContextAad(ctx))).toBe(vector.seal_aad);
		const sealed = sealHybridWith(
			recipient.x25519Pk,
			recipient.mlKemPk,
			envelopePlaintext(contentsOf(vector)),
			ctx,
			unhex(vector.ephemeral_sk),
			unhex(vector.kem_msg),
		);
		expect(hexOf(sealed)).toBe(vector.sealed);
		const input = envelopeSigningInput(spaceId, recipient.id, signedEpoch, sealed);
		expect(hexOf(input)).toBe(vector.signing_input);
		expect(hexOf(signEnvelope(sender.edSeed, spaceId, recipient.id, signedEpoch, sealed))).toBe(
			vector.signature,
		);
	});

	it(`is read as ${vector.expect}`, () => {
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
		if (vector.expect === "accept") {
			const contents = open();
			expect(contents.maxEpoch).toBe(vector.max_epoch);
			expect(contents.epochs.map((e) => e.epoch)).toEqual(vector.plaintext.epochs.map((e) => e.epoch));
			return;
		}
		try {
			open();
		} catch (error) {
			expect(error).toBeInstanceOf(SpaceEnvelopeError);
			expect((error as SpaceEnvelopeError).reason).toBe(vector.expect);
			return;
		}
		throw new Error("the envelope was accepted");
	});
});

describe("sealing and opening an envelope with fresh randomness", () => {
	const [a, b] = [castList[0]!, castList[1]!];
	const epochKey = unhex(vectors.epochs[0]!.epoch_key);
	const contents = {
		spaceId,
		maxEpoch: 0,
		pathKey: unhex(vectors.paths.path_key),
		epochs: [{ epoch: 0, key: epochKey }],
	};
	const recipient = { agentId: b.id, x25519Pk: b.x25519Pk, mlKemPk: b.mlKemPk };
	const epochCommitment = keyCommitment(epochKey, spaceId, 0);
	const pathCommitment = pathKeyCommitment(contents.pathKey, spaceId);
	const attestation: PathKeyAttestation = {
		pathKeyCommitment: pathCommitment,
		signature: signEpoch(a.edSeed, spaceId, 0, epochCommitment, pathCommitment),
		rotatorSigningPk: a.edPk,
	};
	const open = (sealed: Uint8Array, signature: Uint8Array, stored: PathKeyAttestation | null = attestation) =>
		openEnvelope({
			spaceId,
			recipient: { agentId: b.id, x25519Sk: b.x25519Sk, mlKemSk: b.mlKemSk },
			senderSigningPk: a.edPk,
			sealed,
			signature,
			maxEpoch: 0,
			floor: 0,
			commitmentOf: () => epochCommitment,
			pathKeyAttestation: stored ?? undefined,
		});

	it("round-trips", () => {
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		const opened = open(sealed, signature);
		expect(hexOf(opened.epochs[0]!.key)).toBe(hexOf(epochKey));
		expect(hexOf(opened.pathKey)).toBe(hexOf(contents.pathKey));
	});

	it("asks for each epoch's commitment once", () => {
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		const asked: number[] = [];
		openEnvelope({
			spaceId,
			recipient: { agentId: b.id, x25519Sk: b.x25519Sk, mlKemSk: b.mlKemSk },
			senderSigningPk: a.edPk,
			sealed,
			signature,
			maxEpoch: 0,
			floor: 0,
			commitmentOf: (epoch) => {
				asked.push(epoch);
				return epochCommitment;
			},
			pathKeyAttestation: attestation,
		});
		expect(asked).toEqual([0]);
	});

	it("refuses an unknown epoch commitment as commitment_mismatch", () => {
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		const run = () =>
			openEnvelope({
				spaceId,
				recipient: { agentId: b.id, x25519Sk: b.x25519Sk, mlKemSk: b.mlKemSk },
				senderSigningPk: a.edPk,
				sealed,
				signature,
				maxEpoch: 0,
				floor: 0,
				commitmentOf: () => undefined,
				pathKeyAttestation: attestation,
			});
		expect(run).toThrow(SpaceEnvelopeError);
	});

	it("refuses a signature by another key as bad_signature", () => {
		const { sealed } = sealEnvelope(contents, recipient, a.edSeed);
		const forged = ed25519.sign(envelopeSigningInput(spaceId, b.id, 0, sealed), castList[2]!.edSeed);
		expect(() => open(sealed, forged)).toThrow(/bad_signature/);
	});

	it("refuses an envelope when the server returned no path key commitment", () => {
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		expect(() => open(sealed, signature, null)).toThrow(/path_key_mismatch/);
	});

	it("refuses a path key commitment its epoch's rotator did not sign", () => {
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		const unsigned = { ...attestation, rotatorSigningPk: castList[2]!.edPk };
		expect(() => open(sealed, signature, unsigned)).toThrow(/path_key_mismatch/);
	});

	it("refuses a commitment the epoch signature does not cover", () => {
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		const other = pathKeyCommitment(new Uint8Array(32).fill(9), spaceId);
		const swapped = { ...attestation, pathKeyCommitment: other };
		expect(() => open(sealed, signature, swapped)).toThrow(/path_key_mismatch/);
	});

	it("refuses a max_epoch key whose commitment the epoch signature does not cover", () => {
		// The server serves the key's own commitment, so the commitment check passes; the rotator's
		// genuine signature covers a different commitment for that epoch. One value feeds both
		// checks, so the signature check fails: path_key_mismatch (it runs after commitment_mismatch).
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		const signedCommitment = keyCommitment(new Uint8Array(32).fill(5), spaceId, 0);
		const genuine = {
			...attestation,
			signature: signEpoch(a.edSeed, spaceId, 0, signedCommitment, pathCommitment),
		};
		expect(() => open(sealed, signature, genuine)).toThrow(/path_key_mismatch/);
	});

	it("opens without the creator's key when a later rotator re-attested the commitment", () => {
		const { sealed, signature } = sealEnvelope(contents, recipient, a.edSeed);
		const rotator = castList[2]!;
		const reattested = {
			...attestation,
			signature: signEpoch(rotator.edSeed, spaceId, 0, epochCommitment, pathCommitment),
			rotatorSigningPk: rotator.edPk,
		};
		expect(hexOf(open(sealed, signature, reattested).pathKey)).toBe(hexOf(contents.pathKey));
	});
});
