// The spend policy file, `keys/<id>/payments.json`. It holds either today's plain
// policy object, or `{"signed": "<compact JWS>"}` whose claims carry the same policy
// bound to one agent. Reading here decides nothing about trust: ./policy-trust.js
// checks the signature.
import * as fs from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../config.js";
import { unverifiedJwsClaims } from "../crypto/jws.js";
import { validatePathId } from "../crypto/keys.js";
import { X402Error, X402_ERROR } from "./errors.js";
import { claimsPolicy } from "./policy-claims.js";
import { validatePolicy } from "./policy.js";
import type { PaymentPolicy } from "./types.js";

/** The one key of a signed policy file. */
export const SIGNED_POLICY_KEY = "signed";

/** What `payments.json` holds, before any signature is checked. */
export const StoredPolicyKind = {
	Missing: "missing",
	Malformed: "malformed",
	Unsigned: "unsigned",
	Signed: "signed",
} as const;

export type StoredPolicy =
	| {
			kind: typeof StoredPolicyKind.Missing | typeof StoredPolicyKind.Malformed;
	  }
	| { kind: typeof StoredPolicyKind.Unsigned; policy: PaymentPolicy }
	| {
			kind: typeof StoredPolicyKind.Signed;
			policy: PaymentPolicy;
			agentId: string;
			iat: number;
			compact: string;
	  };

function parseStored(raw: unknown): StoredPolicy {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return { kind: StoredPolicyKind.Malformed };
	}
	const fields = raw as Record<string, unknown>;
	try {
		if (!(SIGNED_POLICY_KEY in fields)) {
			validatePolicy(fields as unknown as PaymentPolicy);
			return {
				kind: StoredPolicyKind.Unsigned,
				policy: fields as unknown as PaymentPolicy,
			};
		}
		const compact = fields[SIGNED_POLICY_KEY];
		if (Object.keys(fields).length !== 1 || typeof compact !== "string") {
			return { kind: StoredPolicyKind.Malformed };
		}
		const { agentId, policy, iat } = claimsPolicy(unverifiedJwsClaims(compact));
		return { kind: StoredPolicyKind.Signed, policy, agentId, iat, compact };
	} catch {
		return { kind: StoredPolicyKind.Malformed };
	}
}

function policyPath(configDir: string, agentId: string): string {
	validatePathId(agentId, "agent ID");
	return join(configDir, "keys", agentId, "payments.json");
}

/** The policy file as stored: absent, malformed, unsigned, or signed (unverified). */
export function readStoredPolicy(
	configDir: string,
	agentId: string,
): StoredPolicy {
	let text: string;
	try {
		text = fs.readFileSync(policyPath(configDir, agentId), "utf-8");
	} catch {
		return { kind: StoredPolicyKind.Missing };
	}
	try {
		return parseStored(JSON.parse(text));
	} catch {
		return { kind: StoredPolicyKind.Malformed };
	}
}

/**
 * The policy on disk, signed or not, with its signature NOT checked; null when
 * absent or malformed (deny-by-default). A payer decides trust through
 * `loadPolicyWithTrust`.
 */
export function loadPolicy(
	configDir: string,
	agentId: string,
): PaymentPolicy | null {
	const stored = readStoredPolicy(configDir, agentId);
	return "policy" in stored ? stored.policy : null;
}

function writePolicyFile(
	configDir: string,
	agentId: string,
	body: unknown,
): void {
	const path = policyPath(configDir, agentId);
	fs.mkdirSync(join(configDir, "keys", agentId), {
		recursive: true,
		mode: 0o700,
	});
	writeAtomic(path, JSON.stringify(body, null, 2));
}

/** Write `policy` unsigned. */
export function savePolicy(
	configDir: string,
	agentId: string,
	policy: PaymentPolicy,
): void {
	validatePolicy(policy);
	writePolicyFile(configDir, agentId, policy);
}

/**
 * Write `policy` unsigned unless the file holds a signed one: replacing what the
 * org signed is the org's act (`rine wallet policy set` with the root), never an
 * agent runtime's, so that refuses.
 */
export function savePolicyUnlessSigned(
	configDir: string,
	agentId: string,
	policy: PaymentPolicy,
): void {
	if (readStoredPolicy(configDir, agentId).kind === StoredPolicyKind.Signed) {
		throw new X402Error(
			X402_ERROR.INVALID_POLICY,
			"The spend policy is signed by the org; replace it with `rine wallet policy set` where the org root is",
		);
	}
	savePolicy(configDir, agentId, policy);
}

/** Write a policy `signPolicy` signed for `agentId`. */
export function saveSignedPolicy(
	configDir: string,
	agentId: string,
	compact: string,
): void {
	if (claimsPolicy(unverifiedJwsClaims(compact)).agentId !== agentId) {
		throw new X402Error(
			X402_ERROR.INVALID_POLICY,
			`Signed policy names another agent than ${agentId}`,
		);
	}
	writePolicyFile(configDir, agentId, { [SIGNED_POLICY_KEY]: compact });
}
