// Org-signed spend policies: how far a policy on disk is trusted. `rine wallet policy set`
// signs with the org key when the root is on this machine; a payer reads the file through
// `loadPolicyWithTrust`, which checks the signature against the org key the
// agent's own published key chain names. A policy that fails reads as "confirm
// every payment", never as a refusal of the caps themselves. ./pay-confirm.js turns
// the result into whether a person must say yes.
import { SpendPolicyMode, spendPolicyModeFromEnv } from "../consent-env.js";
import { fetchAgentKeys } from "../crypto/agent-keys.js";
import { JwsTyp, signJws, verifyJws } from "../crypto/jws.js";
import { KeyChainError } from "../crypto/key-chain.js";
import { configDirAt } from "../config-location.js";
import { resolveOwnerDir } from "../owner.js";
import { orgIdOfAgent } from "../own-identity.js";
import { policyClaims } from "./policy-claims.js";
import { readPolicyFloor } from "./policy-floor.js";
import { StoredPolicyKind, readStoredPolicy } from "./policy-store.js";
import type { PaymentPolicy } from "./types.js";

export const PolicyTrust = {
	/** Signed by the agent's own org, for this agent. */
	Signed: "signed",
	/** A plain policy (or none), accepted while signing is not required. */
	Unsigned: "unsigned",
	/** Edited after signing, signed for another agent or org, unreadable, or unsigned where only signed counts. */
	Invalid: "invalid",
} as const;
export type PolicyTrust = (typeof PolicyTrust)[keyof typeof PolicyTrust];

/** A policy as a payer may use it: for `Invalid`, already downgraded to confirm every payment. */
export interface PolicyRead {
	policy: PaymentPolicy | null;
	trust: PolicyTrust;
}

/** Sign `policy` for `agentId` with the org's Ed25519 seed; `iat` defaults to now. */
export function signPolicy(
	policy: PaymentPolicy,
	agentId: string,
	orgSigningSeed: Uint8Array,
	iat: number = Math.floor(Date.now() / 1000),
): string {
	return signJws(
		JwsTyp.SpendPolicy,
		policyClaims(policy, agentId, iat),
		orgSigningSeed,
	);
}

/** The caps as read, with nothing auto-paid and no re-pay. */
function invalid(policy: PaymentPolicy | null): PolicyRead {
	return {
		policy: policy && {
			...policy,
			autoPayThreshold: "0",
			autoPay: false,
			allowRepay: false,
		},
		trust: PolicyTrust.Invalid,
	};
}

/** The client {@link loadPolicyWithTrust} reads an agent's key chain through. */
export type KeysClient = Parameters<typeof fetchAgentKeys>[0];

async function orgSigned(
	compact: string,
	configDir: string,
	agentId: string,
	client: KeysClient,
): Promise<boolean> {
	let orgId: string;
	let orgSigning: Uint8Array;
	try {
		({ orgId, orgSigning } = (await fetchAgentKeys(client, agentId)).keys);
	} catch (err) {
		if (err instanceof KeyChainError) return false;
		throw err;
	}
	// The org id commits to the org key; the dir's own record of the agent's org
	// must agree, so a served chain under another org cannot vouch for a policy.
	const localOrg = orgIdOfAgent(configDir, agentId);
	if (localOrg !== undefined && localOrg !== orgId) return false;
	try {
		verifyJws(compact, orgSigning, JwsTyp.SpendPolicy);
		return true;
	} catch {
		return false;
	}
}

/**
 * Whether a signed policy stamped `iat` clears the owner's floor for `agentId`: no floor
 * file or entry means no floor, equal passes, and an unreadable floor or owner dir fails
 * closed. It never reads the org root, so an agent-only runtime applies it too.
 */
function clearsFloor(configDir: string, agentId: string, iat: number): boolean {
	try {
		const floor = readPolicyFloor(resolveOwnerDir(configDirAt(configDir)), agentId);
		return floor === undefined || iat >= floor;
	} catch {
		return false;
	}
}

/**
 * Read `agentId`'s policy and decide how far to trust it. A transport failure
 * fetching the agent's keys propagates (nothing is paid); a broken chain, a bad
 * signature, another agent's policy, a signed policy older than the owner's floor, or an
 * unreadable file is `Invalid`. Under
 * `SpendPolicyMode.SignedOnly` an unsigned policy is `Invalid` too.
 */
export async function loadPolicyWithTrust(
	configDir: string,
	agentId: string,
	client: KeysClient,
	mode: SpendPolicyMode = spendPolicyModeFromEnv(),
): Promise<PolicyRead> {
	const stored = readStoredPolicy(configDir, agentId);
	if (stored.kind === StoredPolicyKind.Malformed) return invalid(null);
	if (stored.kind !== StoredPolicyKind.Signed) {
		const policy = "policy" in stored ? stored.policy : null;
		return mode === SpendPolicyMode.SignedOnly
			? invalid(policy)
			: { policy, trust: PolicyTrust.Unsigned };
	}
	const holds =
		stored.agentId === agentId &&
		(await orgSigned(stored.compact, configDir, agentId, client)) &&
		clearsFloor(configDir, agentId, stored.iat);
	return holds
		? { policy: stored.policy, trust: PolicyTrust.Signed }
		: invalid(stored.policy);
}
