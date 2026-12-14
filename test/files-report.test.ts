import { describe, expect, it } from "vitest";
import { decodeEnvelope } from "../src/crypto/envelope.js";
import { fromBase64Url } from "../src/crypto/keys.js";
import { type SigContext, verifyMessageSignature } from "../src/crypto/sign.js";
import { type MessageReport, type ReportedMessage, buildReport, validateManifest } from "../src/files/index.js";
import { loadVector } from "./files-local-support.js";

interface ReportCase {
	id: string;
	message: ReportedMessage & { group_id: string | null; to_agent_id: string | null };
	envelope_b64u: string;
	reader_agent_id: string;
	index: number | null;
	note: string | null;
	report: MessageReport;
}

interface Negative {
	id: string;
	report: MessageReport;
	signature_valid: boolean;
}

interface ReportVector {
	sender: { signing_public_key_b64u: string };
	cases: ReportCase[];
	negatives: Negative[];
}

const vector = loadVector<ReportVector>("report.json", "files");
const senderKey = fromBase64Url(vector.sender.signing_public_key_b64u);

const received = (payload: Uint8Array, blobIds: string[]) => {
	const { attachments } = JSON.parse(new TextDecoder().decode(payload)) as { attachments: unknown };
	const result = validateManifest(attachments, { limit: 20, blobIds });
	if (!result.valid) throw new Error(`manifest refused: ${result.reason}`);
	return { attachments: result.entries };
};

const contextOf = (report: MessageReport): SigContext =>
	report.group_id === null
		? { kind: "MessageSig", recipientAgentId: report.recipient_agent_id }
		: { kind: "GroupSig", groupId: report.group_id };

const signatureHolds = (report: MessageReport) =>
	verifyMessageSignature(senderKey, contextOf(report), fromBase64Url(report.payload), fromBase64Url(report.signature));

describe("buildReport against the report vector", () => {
	it.each(vector.cases.map((c) => [c.id, c] as const))("rebuilds %s from its message and envelope", (_id, c) => {
		const envelope = decodeEnvelope(fromBase64Url(c.envelope_b64u));
		const { group_id, to_agent_id, ...rest } = c.message;
		const message = { ...rest, group_id: group_id ?? undefined, to_agent_id: to_agent_id ?? undefined };
		const options = { readerAgentId: c.reader_agent_id, index: c.index ?? undefined, note: c.note ?? undefined };

		const report = buildReport(message, envelope, received(envelope.payload, c.report.blob_ids), options);

		expect(report).toEqual(c.report);
		expect(signatureHolds(report)).toBe(true);
	});

	it("throws RangeError for an attachment the message does not have", () => {
		const c = vector.cases[0] as ReportCase;
		const envelope = decodeEnvelope(fromBase64Url(c.envelope_b64u));
		const message = { ...c.message, group_id: undefined, to_agent_id: c.message.to_agent_id ?? undefined };

		expect(() => buildReport(message, envelope, received(envelope.payload, []), { readerAgentId: c.reader_agent_id, index: 7 })).toThrow(
			RangeError,
		);
	});

	it.each(vector.negatives.map((n) => [n.id, n] as const))("verifies the signature of tampered %s as the vector says", (_id, n) => {
		expect(signatureHolds(n.report)).toBe(n.signature_valid);
	});
});
