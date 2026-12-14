// The 48 KiB inline ceiling, sealed for real: the largest payload must still fit the server's
// encrypted-payload limit in every encryption version (manifest.json inline_ceiling).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ascii } from "../src/crypto/bytes.js";
import { encodeEnvelope } from "../src/crypto/envelope.js";
import { sealHybridWith } from "../src/crypto/hybrid.js";
import { fromBase64Url, toBase64Url } from "../src/crypto/keys.js";
import { mlsGroupIdBytes, openMlsClient } from "../src/crypto/mls.js";
import { sealGroup } from "../src/crypto/sender-keys.js";
import { signMessage } from "../src/crypto/sign.js";
import { INLINE_PAYLOAD_MAX, assertInlineBudget } from "../src/files/index.js";
import { encryptMlsGroupMessage } from "../src/message-mls.js";
import { kat, unhex } from "./crypto/kat-fixture.js";
import { World } from "./crypto/world.js";
import { type InlineCeiling, ceilingPayload } from "./files-ceiling-support.js";
import { loadVector } from "./files-local-support.js";

const ceiling = loadVector<{ inline_ceiling: InlineCeiling }>("manifest.json", "files").inline_ceiling;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const limit = ceiling.encrypted_payload_limit_b64u;

const [recipient, sender] = [0, 1].map((index) => {
	const agent = kat.roots.roots[0].agents[index];
	const keys = agent.gens[0];
	return {
		id: agent.id as string,
		kid: `rine:${agent.id}#${agent.gens[0].gen}`,
		edSeed: unhex(keys.ed25519.seed),
		x25519Pk: unhex(keys.x25519.pk),
		mlKemPk: unhex(keys.ml_kem_768.pk),
	};
});

const payload = ceilingPayload(ceiling);
const payloadBytes = ascii(JSON.stringify(payload));
const inner = (sigKind: "MessageSig" | "GroupSig") => {
	const ctx =
		sigKind === "MessageSig"
			? ({ kind: "MessageSig", recipientAgentId: ceiling.recipient_agent_id } as const)
			: ({ kind: "GroupSig", groupId: ceiling.group_id } as const);
	return encodeEnvelope(sender!.kid, signMessage(sender!.edSeed, ctx, payloadBytes), payloadBytes);
};
const innerOneToOne = inner("MessageSig");
const innerGroup = inner("GroupSig");

describe("the payload at the ceiling", () => {
	it("is exactly INLINE_PAYLOAD_MAX bytes of the recipe's compact JSON", () => {
		expect(assertInlineBudget(payload)).toBe(ceiling.payload_len);
		expect(ceiling.payload_len).toBe(INLINE_PAYLOAD_MAX);
		expect(hex(sha256(payloadBytes))).toBe(ceiling.payload_sha256);
	});

	it("names the vector's sender and recipient", () => {
		expect([recipient!.id, sender!.id]).toEqual([ceiling.recipient_agent_id, ceiling.sender.agent_id]);
	});

	it("is signed into the 1:1 and the group inner envelopes the vector pins", () => {
		expect([innerOneToOne.length, hex(sha256(innerOneToOne))]).toEqual([ceiling.inner_one_to_one.len, ceiling.inner_one_to_one.sha256]);
		expect([innerGroup.length, hex(sha256(innerGroup))]).toEqual([ceiling.inner_group.len, ceiling.inner_group.sha256]);
	});
});

describe("hpke-hybrid-v2 at the ceiling", () => {
	const copies = [
		["recipient copy", ceiling.hpke_hybrid_v2.recipient_copy, recipient!],
		["self copy", ceiling.hpke_hybrid_v2.self_copy, sender!],
	] as const;

	it.each(copies)("seals the %s byte for byte and inside the limit", (_name, copy, owner) => {
		expect(copy.recipient_agent_id).toBe(owner.id);
		const wire = sealHybridWith(
			owner.x25519Pk,
			owner.mlKemPk,
			innerOneToOne,
			{ kind: "AgentMessage", recipientAgentId: owner.id },
			unhex(copy.ephemeral_sk),
			unhex(copy.kem_msg),
		);
		expect([wire.length, hex(sha256(wire)), toBase64Url(wire).length]).toEqual([copy.wire_len, copy.wire_sha256, copy.b64u_len]);
		expect(copy.b64u_len).toBeLessThanOrEqual(limit);
	});
});

describe("sender-key-v1 at the ceiling", () => {
	it("seals the group inner envelope byte for byte and inside the limit", async () => {
		const wireVector = ceiling.sender_key_v1;
		const keyId = unhex(wireVector.sender_key_id);
		const uuid = [0, 4, 6, 8, 10]
			.map((from, i, all) => hex(keyId.subarray(from, all[i + 1] ?? 16)))
			.join("-");
		const random = vi.spyOn(crypto, "getRandomValues").mockImplementation(((target: Uint8Array) => {
			target.set(unhex(wireVector.nonce));
			return target;
		}) as typeof crypto.getRandomValues);
		try {
			const { encryptedPayload } = await sealGroup(sender!.edSeed, sender!.kid, {
				senderKeyId: uuid,
				groupId: ceiling.group_id,
				senderAgentId: sender!.id,
				chainKey: unhex(wireVector.chain_key),
				messageIndex: wireVector.message_index,
				createdAt: 0,
			}, payloadBytes);
			expect([encryptedPayload.length, hex(sha256(encryptedPayload)), toBase64Url(encryptedPayload).length]).toEqual([
				wireVector.wire_len,
				wireVector.wire_sha256,
				wireVector.b64u_len,
			]);
			expect(wireVector.b64u_len).toBeLessThanOrEqual(limit);
		} finally {
			random.mockRestore();
		}
	});
});

describe("mls-v1 at the ceiling", () => {
	const GROUP_ID = "33333333-3333-4333-8333-333333333333";
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rine-ceiling-"));
	});
	afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

	it("fits the vector's wire bound when a real MLS group seals the same payload", async () => {
		const world = new World();
		world.save(tmpDir, world.addAgent({ id: sender!.id }));
		openMlsClient(tmpDir, sender!.id).createGroup(mlsGroupIdBytes(GROUP_ID)).save();

		const enc = await encryptMlsGroupMessage(tmpDir, sender!.id, GROUP_ID, payload);
		const wire = fromBase64Url(enc.encrypted_payload);
		const { max_wire_bytes, max_framing_overhead } = ceiling.mls_v1;

		expect(wire.length).toBeLessThanOrEqual(max_wire_bytes);
		expect(wire.length - 1 - innerGroup.length).toBeLessThanOrEqual(max_framing_overhead);
		expect(enc.encrypted_payload.length).toBeLessThanOrEqual(limit);
	});
});
