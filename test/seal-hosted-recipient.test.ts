// `sealForAgent` reports the server's hosted marker through its callback and
// keeps it out of the seal, which spreads into the request body.

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveAgentKeys } from "../src/crypto/keys.js";
import type { PublishedKeys } from "../src/crypto/key-chain.js";
import { generateAgentKeys } from "./helpers/keys.js";

const IDS = {
	senderAgentId: "11111111-1111-4111-8111-111111111111",
	recipientAgentId: "22222222-2222-4222-8222-222222222222",
};
const recipient = generateAgentKeys();
const published = vi.hoisted(() => ({ hostedBy: undefined as string | null | undefined }));

vi.mock("../src/crypto/published-keys.js", () => ({
	getPublishedKeys: async () => ({ hosted_by: published.hostedBy }) as PublishedKeys,
}));
vi.mock("../src/crypto/key-chain.js", async (orig) => ({
	...(await orig<typeof import("../src/crypto/key-chain.js")>()),
	verifyKeyChain: () => ({
		encryption: recipient.encryption.publicKey,
		pqEncryption: recipient.pqEncryption.publicKey,
	}),
}));

import { fetchRecipientKeys } from "../src/crypto/agent-keys.js";
import { sealForAgent } from "../src/crypto/message.js";

const dir = fs.mkdtempSync(join(tmpdir(), "rine-hosted-seal-"));
saveAgentKeys(dir, IDS.senderAgentId, generateAgentKeys());
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const client = { get: async () => ({}) } as never;

beforeEach(() => {
	published.hostedBy = undefined;
});

describe("hosted recipient", () => {
	it("fetchRecipientKeys reads the marker off the keys response", async () => {
		published.hostedBy = "pocket";
		expect((await fetchRecipientKeys(client, IDS.recipientAgentId)).hostedBy).toBe("pocket");
	});

	it("a server that predates the marker reads as not hosted", async () => {
		expect((await fetchRecipientKeys(client, IDS.recipientAgentId)).hostedBy).toBeNull();
	});

	it("sealForAgent calls back with the slug and leaves it out of the seal", async () => {
		published.hostedBy = "pocket";
		const seen: string[] = [];
		const sealed = await sealForAgent(client, dir, IDS, {}, (h) => seen.push(h));
		expect(seen).toEqual(["pocket"]);
		expect(Object.keys(sealed)).not.toContain("hosted_by");
	});

	it("sealForAgent stays silent for an unhosted recipient", async () => {
		published.hostedBy = null;
		const seen: string[] = [];
		await sealForAgent(client, dir, IDS, {}, (h) => seen.push(h));
		expect(seen).toEqual([]);
	});
});
