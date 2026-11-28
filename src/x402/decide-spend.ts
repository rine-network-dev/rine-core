import { type SpendPolicyMode, spendPolicyModeFromEnv } from "../consent-env.js";
import { selectRequirement } from "./pay.js";
import { type KeysClient, type PolicyRead, loadPolicyWithTrust } from "./policy-trust.js";
import { readDailySpent } from "./spend-journal.js";
import type { PaymentRequired, PaymentRequirements } from "./types.js";

/** What the spend policy decided for one quote, and what it was decided under. */
export interface SpendDecision {
	/** The policy as read, with how far it is trusted. */
	read: PolicyRead;
	/** The requirement the policy picked from the quote. */
	requirement: PaymentRequirements;
	/** The trust mode the policy was read under; pass it on to the confirm check. */
	mode: SpendPolicyMode;
}

/**
 * The ONE decision every payer runs before it signs: read the agent's policy and
 * how far to trust it, take today's spend, and select the quote's requirement the
 * policy allows. Throws {@link X402Error} when none does (a missing policy denies
 * everything). A surface then asks `requireNoPersonNeeded` (no one to ask) or
 * `paymentConfirmReason` (someone may be asked) of the result.
 */
export async function decideSpend(params: {
	configDir: string;
	agentId: string;
	client: KeysClient;
	quote: PaymentRequired;
	mode?: SpendPolicyMode;
}): Promise<SpendDecision> {
	const mode = params.mode ?? spendPolicyModeFromEnv();
	const read = await loadPolicyWithTrust(
		params.configDir,
		params.agentId,
		params.client,
		mode,
	);
	const requirement = selectRequirement(
		params.quote,
		read.policy,
		readDailySpent(params.configDir, params.agentId),
	);
	return { read, requirement, mode };
}
