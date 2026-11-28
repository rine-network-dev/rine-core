import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptMessage } from "../../src/crypto/message.js";
import { World } from "../crypto/world.js";
import { buildReceiptMessage } from "../../src/x402/messages.js";
import { sealedX402Body } from "../../src/x402/sealed-body.js";
import type { SettlementResponse } from "../../src/x402/types.js";

const PAYEE = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const PAYER = "b2c3d4e5-f6a7-8901-bcde-f12345678901";
const SETTLEMENT = {
	success: true,
	transaction: "0xabc",
	network: "eip155:8453",
} as SettlementResponse;

let dir: string;
let world: World;

beforeEach(() => {
	dir = fs.mkdtempSync(join(tmpdir(), "rine-sealed-body-"));
	world = new World();
	world.save(dir, world.addAgent({ id: PAYEE }));
	world.save(dir, world.addAgent({ id: PAYER }));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("sealedX402Body", () => {
	it("test_sealed_body_with_marker_when_built_then_envelope_fields_and_metadata_ride_beside_the_seal", async () => {
		const built = buildReceiptMessage(SETTLEMENT, { emitMarker: true });
		const body = await sealedX402Body(
			world.client() as never,
			dir,
			{ senderAgentId: PAYEE, recipientAgentId: PAYER },
			built,
		);
		expect(body).toMatchObject({
			type: built.type,
			content_type: built.content_type,
			payload_schema: built.payload_schema,
			metadata: built.metadata,
		});
		expect(body.encrypted_payload).toEqual(expect.any(String));
	});

	it("test_sealed_body_without_marker_when_built_then_no_metadata_key", async () => {
		const built = buildReceiptMessage(SETTLEMENT, { emitMarker: false });
		const body = await sealedX402Body(
			world.client() as never,
			dir,
			{ senderAgentId: PAYEE, recipientAgentId: PAYER },
			built,
		);
		expect("metadata" in body).toBe(false);
	});

	it("test_sealed_body_when_opened_by_the_recipient_then_payload_is_the_built_payload", async () => {
		const built = buildReceiptMessage(SETTLEMENT, { emitMarker: true });
		const body = await sealedX402Body(
			world.client() as never,
			dir,
			{ senderAgentId: PAYEE, recipientAgentId: PAYER },
			built,
		);
		const opened = await decryptMessage(
			dir,
			PAYER,
			body.encrypted_payload as string,
			world.client() as never,
			PAYEE,
		);
		expect(JSON.parse(opened.plaintext as string)).toEqual(built.payload);
		expect(opened.verificationStatus).toBe("verified");
	});
});
