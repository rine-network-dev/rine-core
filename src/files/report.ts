// Verifiable reports: what a recipient hands the operator about a file it received.
// The report carries the signed inner envelope exactly as it opened, so the operator checks the
// sender's signature over the payload and opens the blob the signed manifest names, without any
// key of the reporter's. Sending one discloses the reported file, and the rest of the payload.
import type { MessageRead } from "../api-types.js";
import type { InnerEnvelope } from "../crypto/envelope.js";
import { toBase64Url } from "../crypto/keys.js";
import type { ReceivedAttachments } from "./attach.js";

/** The message fields a report places it by; a received row has them all. */
export type ReportedMessage = Pick<MessageRead, "id" | "conversation_id" | "encryption_version"> & {
	readonly from_agent_id: string;
	readonly to_agent_id?: string | null;
	readonly group_id?: string | null;
};

export interface ReportOptions {
	/** The agent that read the message: a group report names it as the recipient. */
	readerAgentId: string;
	/** The attachment reported; absent reports every attachment of the message. */
	index?: number;
	/** What the reporter wants the operator to know. */
	note?: string;
}

/** The report file; `JSON.stringify` of it is what the operator receives. */
export interface MessageReport {
	v: 1;
	message_id: string;
	conversation_id: string;
	group_id: string | null;
	encryption_version: string;
	sender_agent_id: string;
	recipient_agent_id: string;
	kid: string;
	signature: string;
	payload: string;
	blob_ids: string[];
	attachment_index: number | null;
	reporter_note: string | null;
}

function reportedBlobIds(received: ReceivedAttachments, index: number | undefined): string[] {
	const chosen =
		index === undefined
			? received.attachments
			: received.attachments.filter((candidate) => candidate.index === index);
	if (index !== undefined && chosen.length === 0) {
		throw new RangeError(`The message has no attachment ${index}`);
	}
	const ids = chosen.flatMap(({ entry }) => (entry.kind === "blob" ? [entry.blob_id] : []));
	return [...new Set(ids)];
}

/**
 * The report on attachment `options.index` of a received message, or on all of it.
 *
 * `envelope` is the decrypt result's `envelope`: the signed bytes exactly as they opened. The
 * signature covers the 1:1 recipient, so a 1:1 report names the message's recipient and a group
 * report the reader filing it. Throws `RangeError` when the message has no attachment `index`.
 */
export function buildReport(
	message: ReportedMessage,
	envelope: InnerEnvelope,
	received: ReceivedAttachments,
	options: ReportOptions,
): MessageReport {
	const groupId = message.group_id ?? null;
	return {
		v: 1,
		message_id: message.id,
		conversation_id: message.conversation_id,
		group_id: groupId,
		encryption_version: message.encryption_version,
		sender_agent_id: message.from_agent_id,
		recipient_agent_id:
			groupId === null ? (message.to_agent_id ?? options.readerAgentId) : options.readerAgentId,
		kid: envelope.kid,
		signature: toBase64Url(envelope.signature),
		payload: toBase64Url(envelope.payload),
		blob_ids: reportedBlobIds(received, options.index),
		attachment_index: options.index ?? null,
		reporter_note: options.note ?? null,
	};
}
