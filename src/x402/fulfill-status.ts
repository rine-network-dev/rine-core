/**
 * Terminal `status` values of a payee fulfil — typed, never bare strings. The one
 * vocabulary shared by `rine fulfill`, `rine_fulfill` and the settle ladder in
 * {@link fulfillPayment}; the values are part of both surfaces' machine contract.
 */
export const FULFILL_STATUS = {
	SETTLED: "settled",
	SETTLEMENT_FAILED: "settlement-failed",
	VERIFICATION_FAILED: "verification-failed",
	PAYMENT_REFUSED: "payment-refused",
	MALFORMED_PAYLOAD: "malformed-payload",
	FACILITATOR_ERROR: "facilitator-error",
	SENDER_UNVERIFIABLE: "sender-unverifiable",
	NO_KEYS: "no-keys",
	NOT_PAYMENT: "not-payment",
} as const;

export type FulfillStatus = (typeof FULFILL_STATUS)[keyof typeof FULFILL_STATUS];

/** Terminal outcome of the verify→settle ladder (a receipt is sent in all three). */
export type FulfillSettleStatus =
	| typeof FULFILL_STATUS.SETTLED
	| typeof FULFILL_STATUS.SETTLEMENT_FAILED
	| typeof FULFILL_STATUS.VERIFICATION_FAILED;
