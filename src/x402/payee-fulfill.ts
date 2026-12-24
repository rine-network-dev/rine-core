/**
 * The payee's whole fulfil sequence, once, for every surface: decrypt the
 * received payment, refuse what is unsigned or malformed, bind it to the payee's
 * own quote, verify → settle, and thread the receipt. CLI (`rine fulfill`) and
 * MCP (`rine_fulfill`) each run their own pre-checks and render the typed
 * {@link PayeeFulfillResult}; neither reimplements the ladder. Every refusal
 * settles nothing and threads a `payment-failed` receipt, so the payer's thread
 * reaches a terminal state; only a retryable outcome (an unreadable sender key, a
 * facilitator outage) threads none.
 */

import type { MessageRead } from "../api-types.js";
import { decryptMessage } from "../crypto/message.js";
import type { HttpClient } from "../http.js";
import { X402Error, X402_ERROR } from "./errors.js";
import { FULFILL_STATUS } from "./fulfill-status.js";
import { type FacilitatorConfig, X402FacilitatorError } from "./facilitator.js";
import { parseX402Payload } from "./parse.js";
import { sendReceipt } from "./payee-receipt.js";
import {
	type ExpectedTermsInput,
	type FulfillReceipt,
	refusalReceiptBody,
	resolvePayeeRequirement,
	settleToReceipt,
} from "./payee-settle.js";
import { requireVerifiedPlaintext } from "./sender-guard.js";
import type { PaymentPayload, SettlementResponse } from "./types.js";

/** Outcome of {@link fulfillPayment}; `status` is the discriminant. */
export type PayeeFulfillResult =
	| {
			/** The sender's signing key could not be read: nothing settled, no receipt. */
			status: typeof FULFILL_STATUS.SENDER_UNVERIFIABLE;
			error: X402Error;
	  }
	| {
			/** The facilitator HTTP call failed: nothing settled, no receipt. */
			status: typeof FULFILL_STATUS.FACILITATOR_ERROR;
			error: X402FacilitatorError;
	  }
	| {
			/** A refusal: nothing settled, a failure receipt was threaded. */
			status:
				| typeof FULFILL_STATUS.PAYMENT_REFUSED
				| typeof FULFILL_STATUS.MALFORMED_PAYLOAD;
			error: X402Error;
			receipt: MessageRead;
	  }
	| {
			status: FulfillReceipt["status"];
			outcome: FulfillReceipt;
			receipt: MessageRead;
	  };

export interface PayeeFulfillParams {
	client: HttpClient;
	configDir: string;
	/** The received `rine.v1.x402_payment`. */
	message: MessageRead;
	messageId: string;
	payeeAgentId: string;
	payerAgentId: string;
	/** Operator expected terms for an out-of-band quote; empty to use the referenced quote. */
	expected: ExpectedTermsInput;
	facilitator: FacilitatorConfig;
	emitMarker: boolean;
}

export async function fulfillPayment(
	params: PayeeFulfillParams,
): Promise<PayeeFulfillResult> {
	const { client, configDir, message, messageId, payeeAgentId, payerAgentId } =
		params;
	const thread = (receiptBody: SettlementResponse) =>
		sendReceipt({
			client,
			configDir,
			payeeAgentId,
			payerAgentId,
			messageId,
			receiptBody,
			emitMarker: params.emitMarker,
		});

	// Decrypt the signed payment → verbatim x402 PaymentPayload object. The
	// envelope's signature is checked against the payer the server authenticated
	// as the payment's sender.
	const decrypted = await decryptMessage(
		configDir,
		payeeAgentId,
		message.encrypted_payload,
		client,
		payerAgentId,
		payeeAgentId,
		message.created_at,
	);
	// A payment is only the payer's word when the payer signed it, and a
	// structurally malformed one (no `accepted` / no signed authorization) cannot
	// be acted on either. Both are typed refusals that thread a graceful
	// payment-failed receipt, never a stack trace. A sender whose key could not be
	// read is the exception: no receipt, the thread stays open.
	let pp: PaymentPayload;
	try {
		pp = parseX402Payload(
			message.type,
			requireVerifiedPlaintext(decrypted, payerAgentId, messageId),
		) as PaymentPayload;
	} catch (err) {
		if (!(err instanceof X402Error)) throw err;
		if (err.code === X402_ERROR.SENDER_UNVERIFIABLE) {
			return { status: FULFILL_STATUS.SENDER_UNVERIFIABLE, error: err };
		}
		return {
			status:
				err.code === X402_ERROR.INAUTHENTIC_SENDER
					? FULFILL_STATUS.PAYMENT_REFUSED
					: FULFILL_STATUS.MALFORMED_PAYLOAD,
			error: err,
			receipt: await thread(refusalReceiptBody("", "", err.code)),
		};
	}

	// Bind the payment to the ONE payee-issued quote it references (or explicit
	// operator expected terms) and forward the RETURNED payee-owned requirement,
	// never the payer-echoed `pp.accepted`, to the facilitator. A missing/forged
	// ref or a mismatch refuses: nothing settles, a failure receipt is threaded
	// (`network`/`payer` echoed for provenance only; the facilitator is never
	// contacted), so a malicious payer can never coax a settlement.
	let resolved: Awaited<ReturnType<typeof resolvePayeeRequirement>>;
	try {
		resolved = await resolvePayeeRequirement({
			payment: pp,
			expected: params.expected,
			client,
			configDir,
			payeeAgentId,
			conversationId: message.conversation_id,
		});
	} catch (err) {
		if (!(err instanceof X402Error)) throw err;
		return {
			status: FULFILL_STATUS.PAYMENT_REFUSED,
			error: err,
			receipt: await thread(
				refusalReceiptBody(
					pp.accepted.network,
					pp.payload.authorization.from,
					err.code,
				),
			),
		};
	}

	let outcome: FulfillReceipt;
	try {
		outcome = await settleToReceipt(pp, resolved, params.facilitator);
	} catch (err) {
		if (err instanceof X402FacilitatorError) {
			return { status: FULFILL_STATUS.FACILITATOR_ERROR, error: err };
		}
		throw err;
	}
	return {
		status: outcome.status,
		outcome,
		receipt: await thread(outcome.receiptBody),
	};
}
