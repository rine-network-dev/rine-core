// `fulfillPayment`, the payee's whole fulfil ladder shared by `rine fulfill` and
// `rine_fulfill`: decrypt → sender guard → parse → bind to the payee's own quote →
// verify/settle → receipt. The ref-bind/reconcile depth is owned by payee-settle's
// tests and the receipt crypto by payee-receipt's; here those seams are stubbed so
// the ladder's own routing is exercised: which outcome threads which receipt, and
// that a refusal settles nothing yet still terminates the payer's thread.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageRead } from "../../src/api-types.js";
import type { HttpClient } from "../../src/http.js";
import { X402Error, X402_ERROR } from "../../src/x402/errors.js";
import { X402FacilitatorError } from "../../src/x402/facilitator.js";
import { FULFILL_STATUS } from "../../src/x402/fulfill-status.js";
import {
	type PayeeFulfillParams,
	fulfillPayment,
} from "../../src/x402/payee-fulfill.js";

const mockDecryptMessage = vi.fn();
const mockResolvePayeeRequirement = vi.fn();
const mockSettleToReceipt = vi.fn();
const mockSendReceipt = vi.fn();

vi.mock("../../src/crypto/message.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/crypto/message.js")>()),
	decryptMessage: (...a: unknown[]) => mockDecryptMessage(...a),
}));
vi.mock("../../src/x402/payee-receipt.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/x402/payee-receipt.js")>()),
	sendReceipt: (...a: unknown[]) => mockSendReceipt(...a),
}));
vi.mock("../../src/x402/payee-settle.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/x402/payee-settle.js")>()),
	resolvePayeeRequirement: (...a: unknown[]) =>
		mockResolvePayeeRequirement(...a),
	settleToReceipt: (...a: unknown[]) => mockSettleToReceipt(...a),
}));

const PAYER_ID = "11111111-1111-1111-1111-111111111111";
const PAYEE_ID = "22222222-2222-2222-2222-222222222222";
const RESEALER_ID = "55555555-5555-5555-5555-555555555555";
const PAYMENT_ID = "33333333-3333-3333-3333-333333333333";
const QUOTE_ID = "44444444-4444-4444-4444-444444444444";
const EURC = "0x808456652fdb597867f38412077a9182bf77359f";
const PAY_TO = "0x1111111111111111111111111111111111111111";
const NETWORK = "eip155:84532";
const RECEIPT = { id: "receipt-1", conversation_id: "c-1" };
const FACILITATOR = { url: "https://fac.test" };

const REQUIREMENT = {
	scheme: "exact",
	network: NETWORK,
	amount: "100000",
	asset: EURC,
	payTo: PAY_TO,
	maxTimeoutSeconds: 60,
	extra: { name: "EURC", version: "2" },
};

function payment(): Record<string, unknown> {
	return {
		x402Version: 2,
		resource: { description: "translate a document" },
		accepted: REQUIREMENT,
		payload: {
			signature: `0x${"ab".repeat(65)}`,
			authorization: {
				from: PAYER_ID,
				to: PAY_TO,
				value: "100000",
				validAfter: "0",
				validBefore: "9999999999",
				nonce: `0x${"00".repeat(32)}`,
			},
		},
		extensions: {},
	};
}

const MATCH = {
	quoteMessageId: QUOTE_ID,
	amount: "100000",
	asset: EURC,
	network: NETWORK,
};
const SETTLEMENT = {
	success: true,
	transaction: "0xdeadbeef",
	network: "base-sepolia",
	payer: PAYER_ID,
};

function outcome(
	status: string,
	receiptBody: Record<string, unknown> = SETTLEMENT,
): Record<string, unknown> {
	return { status, receiptBody, matchedQuote: MATCH };
}

const message = {
	id: PAYMENT_ID,
	type: "rine.v1.x402_payment",
	conversation_id: "c-1",
	to_agent_id: PAYEE_ID,
	from_agent_id: PAYER_ID,
	encrypted_payload: "CIPHERTEXT",
	created_at: "2026-07-20T00:00:00Z",
} as unknown as MessageRead;

const client = {} as HttpClient;

function params(over: Partial<PayeeFulfillParams> = {}): PayeeFulfillParams {
	return {
		client,
		configDir: "/tmp/payee-fulfill",
		message,
		messageId: PAYMENT_ID,
		payeeAgentId: PAYEE_ID,
		payerAgentId: PAYER_ID,
		expected: {},
		facilitator: FACILITATOR,
		emitMarker: true,
		...over,
	};
}

function decryptsTo(
	plaintext: string,
	verificationStatus = "verified",
	senderKid = `rine:${PAYER_ID}`,
): void {
	mockDecryptMessage.mockResolvedValue({
		plaintext,
		senderKid,
		verified: verificationStatus === "verified",
		verificationStatus,
	});
}

/** The last object argument handed to the shared `sendReceipt`. */
function lastReceiptCall(): Record<string, unknown> {
	const calls = mockSendReceipt.mock.calls;
	return calls[calls.length - 1]?.[0] as Record<string, unknown>;
}

beforeEach(() => {
	mockDecryptMessage.mockReset();
	mockResolvePayeeRequirement.mockReset();
	mockSettleToReceipt.mockReset();
	mockSendReceipt.mockReset();
	decryptsTo(JSON.stringify(payment()));
	mockResolvePayeeRequirement.mockResolvedValue({
		requirement: REQUIREMENT,
		match: MATCH,
	});
	mockSettleToReceipt.mockResolvedValue(outcome(FULFILL_STATUS.SETTLED));
	mockSendReceipt.mockResolvedValue(RECEIPT);
});

describe("fulfillPayment: settle path", () => {
	it("test_settled_payment_threads_the_settlement_receipt_to_the_payer", async () => {
		const result = await fulfillPayment(params());

		expect(result).toMatchObject({
			status: FULFILL_STATUS.SETTLED,
			receipt: RECEIPT,
		});
		expect(mockSendReceipt).toHaveBeenCalledTimes(1);
		expect(lastReceiptCall()).toMatchObject({
			client,
			configDir: "/tmp/payee-fulfill",
			payeeAgentId: PAYEE_ID,
			payerAgentId: PAYER_ID,
			messageId: PAYMENT_ID,
			receiptBody: SETTLEMENT,
			emitMarker: true,
		});
	});

	it("test_envelope_is_checked_against_the_server_authenticated_sender", async () => {
		await fulfillPayment(params());

		const args = mockDecryptMessage.mock.calls[0] as unknown[];
		expect(args[1]).toBe(PAYEE_ID);
		expect(args[4]).toBe(PAYER_ID);
		expect(args[5]).toBe(PAYEE_ID);
		expect(args[6]).toBe("2026-07-20T00:00:00Z");
	});

	it("test_binds_the_payment_for_this_payee_in_this_conversation", async () => {
		await fulfillPayment(params());

		const resolveArgs = mockResolvePayeeRequirement.mock.calls[0]?.[0];
		expect(resolveArgs).toMatchObject({
			payeeAgentId: PAYEE_ID,
			conversationId: "c-1",
			expected: {},
		});
		const [pp, resolvedArg, facilitator] = mockSettleToReceipt.mock.calls[0] ?? [];
		expect(pp.accepted).toBeDefined();
		expect(resolvedArg).toEqual({ requirement: REQUIREMENT, match: MATCH });
		expect(facilitator).toBe(FACILITATOR);
	});

	it("test_operator_expected_terms_are_forwarded_to_the_resolver", async () => {
		const expected = {
			payTo: PAY_TO,
			expectAmount: "0.1",
			expectAsset: EURC,
			expectNetwork: NETWORK,
		};
		await fulfillPayment(params({ expected }));

		expect(mockResolvePayeeRequirement.mock.calls[0]?.[0].expected).toEqual(
			expected,
		);
	});

	it("test_emit_marker_false_is_forwarded_to_the_receipt", async () => {
		await fulfillPayment(params({ emitMarker: false }));

		expect(lastReceiptCall().emitMarker).toBe(false);
	});

	it.each([
		[FULFILL_STATUS.VERIFICATION_FAILED, "signature_mismatch"],
		[FULFILL_STATUS.SETTLEMENT_FAILED, "insufficient_funds"],
	])("test_%s_threads_the_failure_body_verbatim", async (status, reason) => {
		const failure = {
			success: false,
			transaction: "",
			network: NETWORK,
			payer: PAYER_ID,
			errorReason: reason,
		};
		mockSettleToReceipt.mockResolvedValue(outcome(status, failure));

		const result = await fulfillPayment(params());

		expect(result.status).toBe(status);
		expect(lastReceiptCall().receiptBody).toEqual(failure);
	});
});

describe("fulfillPayment: refusals settle nothing but terminate the thread", () => {
	it.each([
		X402_ERROR.NO_QUOTE,
		X402_ERROR.REQUIREMENT_MISMATCH,
		X402_ERROR.INVALID_REQUIREMENT,
		X402_ERROR.UNKNOWN_ASSET_DECIMALS,
	])("test_resolver_refusal_%s_threads_a_failure_receipt", async (code) => {
		mockResolvePayeeRequirement.mockRejectedValue(new X402Error(code, "nope"));

		const result = await fulfillPayment(params());

		expect(result).toMatchObject({
			status: FULFILL_STATUS.PAYMENT_REFUSED,
			receipt: RECEIPT,
		});
		expect((result as { error: X402Error }).error.code).toBe(code);
		expect(mockSettleToReceipt).not.toHaveBeenCalled();
		expect(mockSendReceipt).toHaveBeenCalledTimes(1);
		expect(lastReceiptCall()).toMatchObject({
			payeeAgentId: PAYEE_ID,
			payerAgentId: PAYER_ID,
			emitMarker: true,
			receiptBody: {
				success: false,
				transaction: "",
				network: NETWORK,
				payer: PAYER_ID,
				errorReason: code,
			},
		});
	});

	it("test_resolver_failure_that_is_not_an_x402_error_propagates", async () => {
		mockResolvePayeeRequirement.mockRejectedValue(new Error("boom"));

		await expect(fulfillPayment(params())).rejects.toThrow("boom");
		expect(mockSendReceipt).not.toHaveBeenCalled();
	});

	it("test_undecodable_payload_is_malformed_with_an_empty_provenance_receipt", async () => {
		decryptsTo(JSON.stringify({ payload: {} }));

		const result = await fulfillPayment(params());

		expect(result).toMatchObject({
			status: FULFILL_STATUS.MALFORMED_PAYLOAD,
			receipt: RECEIPT,
		});
		expect((result as { error: X402Error }).error.code).toBe(
			X402_ERROR.MALFORMED_PAYLOAD,
		);
		expect(mockResolvePayeeRequirement).not.toHaveBeenCalled();
		expect(lastReceiptCall().receiptBody).toEqual({
			success: false,
			transaction: "",
			network: "",
			payer: "",
			errorReason: X402_ERROR.MALFORMED_PAYLOAD,
		});
	});

	it.each(["sender-mismatch", "invalid"])(
		"test_payment_not_signed_by_its_sender_is_refused_%s",
		async (verificationStatus) => {
			decryptsTo(JSON.stringify(payment()), verificationStatus, `rine:${RESEALER_ID}`);

			const result = await fulfillPayment(params());

			expect(result.status).toBe(FULFILL_STATUS.PAYMENT_REFUSED);
			expect((result as { error: X402Error }).error.code).toBe(
				X402_ERROR.INAUTHENTIC_SENDER,
			);
			expect(mockResolvePayeeRequirement).not.toHaveBeenCalled();
			expect(mockSettleToReceipt).not.toHaveBeenCalled();
			expect(lastReceiptCall().receiptBody).toMatchObject({
				success: false,
				errorReason: X402_ERROR.INAUTHENTIC_SENDER,
			});
		},
	);

	it("test_resealed_payment_is_refused_under_expected_terms_too", async () => {
		decryptsTo(JSON.stringify(payment()), "sender-mismatch", `rine:${RESEALER_ID}`);
		const expected = {
			payTo: PAY_TO,
			expectAmount: "0.10",
			expectAsset: EURC,
			expectNetwork: NETWORK,
		};

		const result = await fulfillPayment(params({ expected }));

		expect(result.status).toBe(FULFILL_STATUS.PAYMENT_REFUSED);
		expect(mockResolvePayeeRequirement).not.toHaveBeenCalled();
		expect(mockSettleToReceipt).not.toHaveBeenCalled();
	});
});

describe("fulfillPayment: retryable outcomes thread no receipt", () => {
	it("test_unreadable_sender_key_is_sender_unverifiable_with_no_receipt", async () => {
		decryptsTo(JSON.stringify(payment()), "unverifiable", `rine:${RESEALER_ID}`);

		const result = await fulfillPayment(params());

		expect(result.status).toBe(FULFILL_STATUS.SENDER_UNVERIFIABLE);
		expect((result as { error: X402Error }).error.code).toBe(
			X402_ERROR.SENDER_UNVERIFIABLE,
		);
		expect(mockResolvePayeeRequirement).not.toHaveBeenCalled();
		expect(mockSendReceipt).not.toHaveBeenCalled();
	});

	it("test_facilitator_http_failure_is_facilitator_error_with_no_receipt", async () => {
		const failure = new X402FacilitatorError("verify 400", 400, {
			error: "no resource",
		});
		mockSettleToReceipt.mockRejectedValue(failure);

		const result = await fulfillPayment(params());

		expect(result).toEqual({
			status: FULFILL_STATUS.FACILITATOR_ERROR,
			error: failure,
		});
		expect(mockSendReceipt).not.toHaveBeenCalled();
	});

	it("test_settle_failure_that_is_not_a_facilitator_error_propagates", async () => {
		mockSettleToReceipt.mockRejectedValue(new Error("boom"));

		await expect(fulfillPayment(params())).rejects.toThrow("boom");
		expect(mockSendReceipt).not.toHaveBeenCalled();
	});
});
