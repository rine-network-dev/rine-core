import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SpendPolicyMode } from "../../src/consent-env.js";
import { decideSpend } from "../../src/x402/decide-spend.js";
import { X402Error, X402_ERROR } from "../../src/x402/errors.js";
import { savePolicy } from "../../src/x402/policy-store.js";
import { PolicyTrust } from "../../src/x402/policy-trust.js";
import type { PaymentPolicy, PaymentRequired } from "../../src/x402/types.js";

const AGENT = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const POLICY: PaymentPolicy = {
	perTxCap: "10.00",
	dailyCap: "20.00",
	allowedAssets: ["USDC"],
	allowedNetworks: ["eip155:84532"],
	autoPayThreshold: "1.00",
};
const QUOTE = {
	x402Version: 2,
	resource: { url: "https://example.test/r" },
	accepts: [
		{
			scheme: "exact",
			network: "eip155:84532",
			amount: "100000",
			asset: USDC,
			payTo: "0x2B5AD5c4795c026514f8317c7a215E218DcCD6cF",
			maxTimeoutSeconds: 60,
			extra: { name: "USDC", version: "2" },
		},
	],
} as unknown as PaymentRequired;
const NO_KEYS = { get: async () => { throw new Error("an unsigned policy needs no key chain"); } };

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(join(tmpdir(), "rine-decide-spend-"));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("decideSpend", () => {
	it("test_decide_spend_with_unsigned_policy_when_quote_fits_then_requirement_and_trust_returned", async () => {
		savePolicy(dir, AGENT, POLICY);
		const decision = await decideSpend({
			configDir: dir,
			agentId: AGENT,
			client: NO_KEYS,
			quote: QUOTE,
			mode: SpendPolicyMode.Any,
		});
		expect(decision.read.trust).toBe(PolicyTrust.Unsigned);
		expect(decision.requirement.amount).toBe("100000");
		expect(decision.mode).toBe(SpendPolicyMode.Any);
	});

	it("test_decide_spend_without_a_policy_when_asked_then_refuses_with_a_policy_error", async () => {
		const refusal = decideSpend({
			configDir: dir,
			agentId: AGENT,
			client: NO_KEYS,
			quote: QUOTE,
			mode: SpendPolicyMode.Any,
		});
		await expect(refusal).rejects.toBeInstanceOf(X402Error);
		await expect(refusal).rejects.toMatchObject({
			code: X402_ERROR.NO_ACCEPTABLE_REQUIREMENT,
		});
	});
});
