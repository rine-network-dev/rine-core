// When a payment needs a person's yes, and the refusal for a surface with no one to ask.
// ./policy-trust.js decides how far the spend policy on disk is trusted.
import { SPEND_POLICY_ENV, SpendPolicyMode } from "../consent-env.js";
import { X402Error, X402_ERROR } from "./errors.js";
import { isAutoPayable } from "./policy.js";
import { type PolicyRead, PolicyTrust } from "./policy-trust.js";
import type { PaymentRequirements } from "./types.js";

/** Why a payment needs a person's yes before it is signed. */
export const PayConfirm = {
	Untrusted: "policy-untrusted",
	AboveAutoPay: "above-auto-pay",
	Repay: "repay-not-allowed",
} as const;
export type PayConfirm = (typeof PayConfirm)[keyof typeof PayConfirm];

/** Each {@link PayConfirm} reason as a sentence completing "... because": what a person is told. */
export const PAY_CONFIRM_WHY: Record<PayConfirm, string> = {
	[PayConfirm.Untrusted]:
		`the spend policy on disk cannot be trusted, because it changed after the org signed it, it was signed for another agent, or it is unsigned while ${SPEND_POLICY_ENV}=signed asks for a signed one`,
	[PayConfirm.AboveAutoPay]:
		"the signed spend policy does not let this quote pay without asking",
	[PayConfirm.Repay]:
		"the signed spend policy does not allow paying a quote a second time",
};

/**
 * Why paying `req` needs a person's yes, or null when the surface may go ahead.
 * Outside `SignedOnly` only an untrusted policy asks, so a default setup sees
 * nothing new. Under `SignedOnly` the signed `auto_pay`/`repay` fields decide,
 * never a caller's flag: above the auto-pay line, or a re-pay the policy does
 * not allow, asks too.
 */
export function paymentConfirmReason(
	read: PolicyRead,
	req: PaymentRequirements,
	mode: SpendPolicyMode,
	opts: { repay: boolean },
): PayConfirm | null {
	if (read.trust === PolicyTrust.Invalid || read.policy === null) {
		return PayConfirm.Untrusted;
	}
	if (mode !== SpendPolicyMode.SignedOnly) return null;
	if (opts.repay && read.policy.allowRepay !== true) return PayConfirm.Repay;
	if (!isAutoPayable(read.policy, req)) return PayConfirm.AboveAutoPay;
	return null;
}

/**
 * Refuse a payment the spend policy says a person must approve, for a surface
 * with no one to ask (the SDK payer, `createX402Fetch`): an untrusted policy is
 * `policy-untrusted`; under `SignedOnly` a quote above the signed auto-pay line,
 * or a re-pay the policy does not allow, is `needs-confirmation`.
 */
export function requireNoPersonNeeded(
	read: PolicyRead,
	req: PaymentRequirements,
	mode: SpendPolicyMode,
	opts: { repay: boolean },
): void {
	const reason = paymentConfirmReason(read, req, mode, opts);
	if (reason === null) return;
	throw new X402Error(
		reason === PayConfirm.Untrusted ? X402_ERROR.POLICY_UNTRUSTED : X402_ERROR.NEEDS_CONFIRMATION,
		`A person must approve this payment and nobody is here to ask: ${PAY_CONFIRM_WHY[reason]}.`,
		{ reason },
	);
}
