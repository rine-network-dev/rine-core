import { describe, expect, it } from "vitest";
import { sealContextAad } from "../src/crypto/hybrid.js";
import {
	SpaceMetaMismatchError,
	SpacePathError,
	checkPathBinding,
	epochSigningInput,
	epochSubkeys,
	keyCommitment,
	matchesCommitment,
	normalizeSpacePath,
	pathKeyCommitment,
	pathTag,
	signEpoch,
	verifyEpochSignature,
} from "../src/spaces/index.js";
import { cast, castList, hexOf, unhex, vectors } from "./spaces-support.js";

const spaceId = vectors.space_id;
const pathKey = unhex(vectors.paths.path_key);

describe("space paths", () => {
	it.each(vectors.paths.accept)("normalizes $input", ({ input, path }) => {
		expect(normalizeSpacePath(input)).toEqual({ ok: true, path });
	});

	it.each(vectors.paths.reject)("refuses $input as $problem", ({ input, problem }) => {
		expect(normalizeSpacePath(input)).toEqual({ ok: false, problem });
	});

	it("refuses a non-string as not_string", () => {
		expect(normalizeSpacePath(42)).toEqual({ ok: false, problem: "not_string" });
	});

	it.each(vectors.paths.tags)("tags $path", ({ path, tag }) => {
		expect(pathTag(pathKey, path)).toBe(tag);
	});

	it("tags the same path for NFC and NFD input", () => {
		expect(pathTag(pathKey, "café/menu.md")).toBe(pathTag(pathKey, "café/menu.md"));
	});

	it("throws a typed error for a refused path", () => {
		expect(() => pathTag(pathKey, "a/../b")).toThrow(SpacePathError);
	});

	it.each(vectors.paths.binding)("binding $meta_path against $entry_tag is $expect", (binding) => {
		const run = () => checkPathBinding(pathKey, binding.entry_tag, binding.meta_path);
		if (binding.expect === "accept") expect(run).not.toThrow();
		else expect(run).toThrow(SpaceMetaMismatchError);
	});
});

describe("epoch keys", () => {
	const agentOf = (kid: string) => castList.find((agent) => agent.kid === kid);

	it.each(vectors.epochs)("derives epoch $epoch exactly", (vector) => {
		const key = unhex(vector.epoch_key);
		const { metaKey, wrapKey } = epochSubkeys(key, spaceId);
		expect(hexOf(metaKey)).toBe(vector.meta_key);
		expect(hexOf(wrapKey)).toBe(vector.wrap_key);
		const commitment = keyCommitment(key, spaceId, vector.epoch);
		expect(hexOf(commitment)).toBe(vector.key_commitment);
		expect(matchesCommitment(key, spaceId, vector.epoch, commitment)).toBe(true);
		const pathCommitment = unhex(vector.path_key_commitment);
		expect(hexOf(pathCommitment)).toBe(hexOf(pathKeyCommitment(pathKey, spaceId)));
		expect(hexOf(epochSigningInput(spaceId, vector.epoch, commitment, pathCommitment))).toBe(vector.signing_input);
		const rotator = agentOf(vector.rotator_kid);
		expect(rotator).toBeDefined();
		const signature = signEpoch(rotator!.edSeed, spaceId, vector.epoch, commitment, pathCommitment);
		expect(hexOf(signature)).toBe(vector.signature);
		expect(verifyEpochSignature(rotator!.edPk, spaceId, vector.epoch, commitment, pathCommitment, signature)).toBe(true);
	});

	it("refuses an epoch signature under another agent's key", () => {
		const [vector] = vectors.epochs;
		const commitment = unhex(vector!.key_commitment);
		const pathCommitment = unhex(vector!.path_key_commitment);
		expect(verifyEpochSignature(cast.c.edPk, spaceId, 0, commitment, pathCommitment, unhex(vector!.signature))).toBe(false);
	});

	it("refuses an epoch signature that covers another path key commitment", () => {
		const [vector] = vectors.epochs;
		const commitment = unhex(vector!.key_commitment);
		const other = pathKeyCommitment(new Uint8Array(32).fill(7), spaceId);
		const rotator = agentOf(vector!.rotator_kid)!;
		expect(verifyEpochSignature(rotator.edPk, spaceId, 0, commitment, other, unhex(vector!.signature))).toBe(false);
	});

	it("does not match a commitment for another epoch", () => {
		const key = unhex(vectors.epochs[1]!.epoch_key);
		expect(matchesCommitment(key, spaceId, 0, unhex(vectors.epochs[1]!.key_commitment))).toBe(false);
	});
});

describe("seal context for space envelopes", () => {
	it("is 0x04, the label, a separator, both raw ids and the u32 max epoch", () => {
		const aad = sealContextAad({
			kind: "SpaceEnvelope",
			spaceId,
			recipientAgentId: cast.a.id,
			maxEpoch: 1,
		});
		const expected = `04${Buffer.from("rine.v1.space-envelope").toString("hex")}00${spaceId.replaceAll("-", "")}${cast.a.id.replaceAll("-", "")}00000001`;
		expect(hexOf(aad)).toBe(expected);
	});

	it("refuses a max epoch that does not fit a u32", () => {
		const ctx = { kind: "SpaceEnvelope" as const, spaceId, recipientAgentId: cast.a.id };
		expect(() => sealContextAad({ ...ctx, maxEpoch: -1 })).toThrow();
		expect(() => sealContextAad({ ...ctx, maxEpoch: 2 ** 32 })).toThrow();
	});
});
