import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SpendPolicyMode } from "../src/consent-env.js";
import { OWNER_DIR_ENV } from "../src/owner.js";
import { POLICY_FLOORS_FILE, raisePolicyFloor } from "../src/x402/policy-floor.js";
import { deriveOrg } from "../src/crypto/derive.js";
import { DEFAULT_PROFILE } from "../src/config-location.js";
import { saveProfiles } from "../src/profiles.js";
import { FIXTURE_ROOT } from "../src/testing.js";
import { X402Error, X402_ERROR } from "../src/x402/errors.js";
import { isAutoPayable } from "../src/x402/policy.js";
import { PAY_CONFIRM_WHY, PayConfirm, paymentConfirmReason, requireNoPersonNeeded } from "../src/x402/pay-confirm.js";
import { PolicyTrust, loadPolicyWithTrust, signPolicy } from "../src/x402/policy-trust.js";
import {
	loadPolicy,
	saveSignedPolicy,
	savePolicy,
} from "../src/x402/policy-store.js";
import type { PaymentPolicy, PaymentRequirements } from "../src/x402/types.js";

/**
 * The TypeScript half of the spend-policy parity gate. The vectors were signed by
 * this implementation once and are replayed, never regenerated, by both stacks
 * (`rine-sdk/tests/test_x402/test_policy_trust.py` is the Python half).
 */
const VECTORS = JSON.parse(
	fs.readFileSync(
		fileURLToPath(new URL("./fixtures/spend-policy-vectors.json", import.meta.url)),
		"utf-8",
	),
) as {
	agent_id: string;
	org_id: string;
	iat: number;
	policy_input: PaymentPolicy;
	signed_compact: string;
	published_keys: unknown;
	cases: {
		name: string;
		file: unknown;
		mode: "any" | "signed";
		trust: string;
		policy: PaymentPolicy | null;
	}[];
};
const AGENT = VECTORS.agent_id;
const ORG_SEED = deriveOrg(FIXTURE_ROOT).ed25519.privateKey;
const MODES = { any: SpendPolicyMode.Any, signed: SpendPolicyMode.SignedOnly };

const REQ: PaymentRequirements = {
	scheme: "exact",
	network: "eip155:8453",
	amount: "100000",
	asset: "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42",
	payTo: "0x00000000000000000000000000000000000000ff",
	maxTimeoutSeconds: 60,
	extra: { name: "EURC", version: "2" },
};

let dir: string;
let ownerDir: string;

/** A client that serves the agent's own published key chain and nothing else. */
function keysClient() {
	return {
		get: async (path: string) => {
			if (path !== `/agents/${AGENT}/keys`) throw new Error(`unexpected GET ${path}`);
			return structuredClone(VECTORS.published_keys);
		},
	};
}

function writeFile(body: unknown): void {
	fs.mkdirSync(join(dir, "keys", AGENT), { recursive: true });
	fs.writeFileSync(join(dir, "keys", AGENT, "payments.json"), JSON.stringify(body));
}

function nameOrg(orgId: string): void {
	saveProfiles(dir, {
		[DEFAULT_PROFILE]: { org_id: orgId, principal: `agent:${AGENT}`, agent_id: AGENT },
	});
}

beforeEach(() => {
	dir = fs.mkdtempSync(join(tmpdir(), "rine-policy-trust-"));
	ownerDir = fs.mkdtempSync(join(tmpdir(), "rine-policy-owner-"));
	process.env[OWNER_DIR_ENV] = ownerDir;
	nameOrg(VECTORS.org_id);
});

afterEach(() => {
	delete process.env[OWNER_DIR_ENV];
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(ownerDir, { recursive: true, force: true });
});

describe("spend-policy vectors", () => {
	it("signs the recorded policy to the recorded bytes", () => {
		expect(signPolicy(VECTORS.policy_input, AGENT, ORG_SEED, VECTORS.iat)).toBe(
			VECTORS.signed_compact,
		);
	});

	for (const vector of VECTORS.cases) {
		it(vector.name, async () => {
			if (vector.file !== null) writeFile(vector.file);
			const read = await loadPolicyWithTrust(dir, AGENT, keysClient(), MODES[vector.mode]);
			expect(read).toEqual({ trust: vector.trust, policy: vector.policy });
		});
	}
});

describe("loadPolicyWithTrust", () => {
	it("gives Signed for a policy signed and saved here", async () => {
		saveSignedPolicy(dir, AGENT, signPolicy(VECTORS.policy_input, AGENT, ORG_SEED));
		const read = await loadPolicyWithTrust(dir, AGENT, keysClient(), SpendPolicyMode.Any);
		expect(read.trust).toBe(PolicyTrust.Signed);
	});

	it("gives Invalid when the dir records the agent under another org", async () => {
		nameOrg("00000000-0000-4000-8000-000000000000");
		writeFile({ signed: VECTORS.signed_compact });
		const read = await loadPolicyWithTrust(dir, AGENT, keysClient(), SpendPolicyMode.Any);
		expect(read.trust).toBe(PolicyTrust.Invalid);
	});

	it("gives Invalid when the served chain is broken", async () => {
		writeFile({ signed: VECTORS.signed_compact });
		const broken = {
			get: async () => ({ ...(VECTORS.published_keys as object), org_id: VECTORS.agent_id }),
		};
		const read = await loadPolicyWithTrust(dir, AGENT, broken, SpendPolicyMode.Any);
		expect(read.trust).toBe(PolicyTrust.Invalid);
	});

	it("lets a key fetch failure propagate instead of deciding trust", async () => {
		writeFile({ signed: VECTORS.signed_compact });
		const offline = { get: async () => Promise.reject(new Error("offline")) };
		await expect(
			loadPolicyWithTrust(dir, AGENT, offline, SpendPolicyMode.Any),
		).rejects.toThrow("offline");
	});

	it("never fetches keys for an unsigned policy", async () => {
		savePolicy(dir, AGENT, VECTORS.policy_input);
		const read = await loadPolicyWithTrust(dir, AGENT, { get: async () => {
			throw new Error("no fetch expected");
		} }, SpendPolicyMode.Any);
		expect(read.trust).toBe(PolicyTrust.Unsigned);
	});
});

describe("the spend-policy version floor", () => {
	const trustOf = async (mode = SpendPolicyMode.Any) =>
		(await loadPolicyWithTrust(dir, AGENT, keysClient(), mode)).trust;

	it("test_policy_trust_when_signed_iat_below_floor_is_invalid", async () => {
		writeFile({ signed: VECTORS.signed_compact });
		raisePolicyFloor(ownerDir, AGENT, VECTORS.iat + 1);
		expect(await trustOf()).toBe(PolicyTrust.Invalid);
	});

	it("test_policy_trust_when_signed_iat_equals_floor_is_signed", async () => {
		writeFile({ signed: VECTORS.signed_compact });
		raisePolicyFloor(ownerDir, AGENT, VECTORS.iat);
		expect(await trustOf()).toBe(PolicyTrust.Signed);
	});

	it("test_policy_trust_when_floor_file_missing_is_signed", async () => {
		writeFile({ signed: VECTORS.signed_compact });
		expect(await trustOf()).toBe(PolicyTrust.Signed);
	});

	it("test_policy_trust_when_floor_names_only_another_agent_is_signed", async () => {
		writeFile({ signed: VECTORS.signed_compact });
		raisePolicyFloor(ownerDir, "7d2e3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b", VECTORS.iat + 1);
		expect(await trustOf()).toBe(PolicyTrust.Signed);
	});

	it("test_policy_trust_when_floor_file_malformed_is_invalid", async () => {
		writeFile({ signed: VECTORS.signed_compact });
		for (const body of ["not json", "[]", JSON.stringify({ [AGENT]: "late" })]) {
			fs.writeFileSync(join(ownerDir, POLICY_FLOORS_FILE), body);
			expect(await trustOf()).toBe(PolicyTrust.Invalid);
		}
	});

	it("test_policy_trust_when_unsigned_ignores_floor", async () => {
		savePolicy(dir, AGENT, VECTORS.policy_input);
		fs.writeFileSync(join(ownerDir, POLICY_FLOORS_FILE), "not json");
		expect(await trustOf()).toBe(PolicyTrust.Unsigned);
	});
});

describe("Invalid means confirm every payment", () => {
	it("makes isAutoPayable false for every quote, a zero-amount one included", async () => {
		writeFile({ signed: VECTORS.signed_compact.replace(/.$/, "A") });
		const { policy, trust } = await loadPolicyWithTrust(dir, AGENT, keysClient(), SpendPolicyMode.Any);
		expect(trust).toBe(PolicyTrust.Invalid);
		expect(policy).not.toBeNull();
		expect(isAutoPayable(policy as PaymentPolicy, REQ)).toBe(false);
		expect(isAutoPayable(policy as PaymentPolicy, { ...REQ, amount: "0" })).toBe(false);
	});
});

describe("loadPolicy", () => {
	it("reads a signed file's policy without checking it", () => {
		writeFile({ signed: VECTORS.signed_compact });
		expect(loadPolicy(dir, AGENT)?.perTxCap).toBe("1.00");
	});

	it("is null for a malformed file", () => {
		writeFile({ perTxCap: 5 });
		expect(loadPolicy(dir, AGENT)).toBeNull();
	});
});

describe("saveSignedPolicy", () => {
	it("refuses a policy signed for another agent", () => {
		const other = "7d2e3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
		expect(() =>
			saveSignedPolicy(dir, AGENT, signPolicy(VECTORS.policy_input, other, ORG_SEED)),
		).toThrow(/another agent/);
	});

	it("refuses to sign a list entry holding a comma", () => {
		expect(() =>
			signPolicy({ ...VECTORS.policy_input, allowedAssets: ["A,B"] }, AGENT, ORG_SEED),
		).toThrow(/cannot be signed/);
	});
});

describe("paymentConfirmReason", () => {
	const signed = { policy: { ...VECTORS.policy_input, autoPay: true, allowRepay: false }, trust: PolicyTrust.Signed };
	const below = { ...REQ, amount: "100000" };
	const above = { ...REQ, amount: "900000" };

	it("asks nothing in the default mode for a trusted policy", () => {
		expect(paymentConfirmReason(signed, above, SpendPolicyMode.Any, { repay: true })).toBeNull();
		const unsigned = { ...signed, trust: PolicyTrust.Unsigned };
		expect(paymentConfirmReason(unsigned, above, SpendPolicyMode.Any, { repay: true })).toBeNull();
	});

	it("asks for an untrusted policy in every mode", () => {
		const invalid = { ...signed, trust: PolicyTrust.Invalid };
		for (const mode of [SpendPolicyMode.Any, SpendPolicyMode.SignedOnly]) {
			expect(paymentConfirmReason(invalid, below, mode, { repay: false })).toBe(PayConfirm.Untrusted);
		}
	});

	it("lets the signed fields, not the caller, decide under SignedOnly", () => {
		const mode = SpendPolicyMode.SignedOnly;
		expect(paymentConfirmReason(signed, below, mode, { repay: false })).toBeNull();
		expect(paymentConfirmReason(signed, above, mode, { repay: false })).toBe(PayConfirm.AboveAutoPay);
		expect(paymentConfirmReason(signed, below, mode, { repay: true })).toBe(PayConfirm.Repay);
		const repayable = { ...signed, policy: { ...signed.policy, allowRepay: true } };
		expect(paymentConfirmReason(repayable, below, mode, { repay: true })).toBeNull();
	});
});

describe("the wording a person reads", () => {
	const signed = { policy: { ...VECTORS.policy_input, autoPay: true, allowRepay: false }, trust: PolicyTrust.Signed };
	const invalid = { ...signed, trust: PolicyTrust.Invalid };
	const above = { ...REQ, amount: "900000" };
	const refusalOf = (fn: () => void): X402Error => {
		try {
			fn();
		} catch (err) {
			return err as X402Error;
		}
		throw new Error("expected a refusal");
	};

	it("keeps the PAY_CONFIRM_WHY sentences word for word", () => {
		expect(PAY_CONFIRM_WHY).toEqual({
			"policy-untrusted":
				"the spend policy on disk cannot be trusted, because it changed after the org signed it, it was signed for another agent, or it is unsigned while RINE_SPEND_POLICY=signed asks for a signed one",
			"above-auto-pay": "the signed spend policy does not let this quote pay without asking",
			"repay-not-allowed": "the signed spend policy does not allow paying a quote a second time",
		});
	});

	it("refuses an untrusted policy with the one pay-confirm sentence", () => {
		const refused = refusalOf(() => requireNoPersonNeeded(invalid, above, SpendPolicyMode.Any, { repay: false }));

		expect(refused.code).toBe(X402_ERROR.POLICY_UNTRUSTED);
		expect(refused.message).toBe(
			"A person must approve this payment and nobody is here to ask: the spend policy on disk cannot be trusted, because it changed after the org signed it, it was signed for another agent, or it is unsigned while RINE_SPEND_POLICY=signed asks for a signed one.",
		);
		expect(refused.details).toEqual({ reason: PayConfirm.Untrusted });
	});

	it("refuses a quote above the signed auto-pay line with the one pay-confirm sentence", () => {
		const refused = refusalOf(() => requireNoPersonNeeded(signed, above, SpendPolicyMode.SignedOnly, { repay: false }));

		expect(refused.code).toBe(X402_ERROR.NEEDS_CONFIRMATION);
		expect(refused.message).toBe(
			"A person must approve this payment and nobody is here to ask: the signed spend policy does not let this quote pay without asking.",
		);
		expect(refused.details).toEqual({ reason: PayConfirm.AboveAutoPay });
	});
});
