import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fromBase64Url } from "../src/crypto/keys.js";
import type { MessageDecryptResult } from "../src/crypto/message.js";
import {
	type ClassReason,
	type SenderClass,
	classifyShown,
} from "../src/index.js";

/**
 * The TypeScript half of the classifier decision gate: what class and reason a row
 * gets, replayed from one hand-written fixture shared with the Python twin
 * (`rine-sdk/tests/contract/test_operator_classify_golden.py`). Neither stack
 * regenerates it, so a stack cannot move its own goalposts.
 */
const FIXTURE = fileURLToPath(
	new URL("./fixtures/operator-classify-vectors.json", import.meta.url),
);

interface Step {
	row_id: string;
	from_agent_id: string;
	encryption_version: string;
	encrypted_payload: string;
	verified: boolean;
	verifying_key: string | null;
	plaintext: string;
	context_only: string | null;
	renders_text: boolean;
	type: string;
	expected: { class: SenderClass; reason: ClassReason };
}

interface Case {
	name: string;
	pin: { agent_id: string; signing_key: string } | null;
	self_id: string;
	now: string;
	steps: Step[];
}

const cases = (JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as { cases: Case[] })
	.cases;

function resultOf(step: Step): MessageDecryptResult {
	return {
		plaintext: step.plaintext,
		verified: step.verified,
		verificationStatus: step.verified ? "verified" : "unverifiable",
		verifyingKey:
			step.verifying_key === null ? null : fromBase64Url(step.verifying_key),
	} as MessageDecryptResult;
}

describe("operator classifier golden", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(join(tmpdir(), "rine-classify-golden-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("test_classify_vectors_when_loaded_then_every_class_is_covered", () => {
		const classes = new Set(cases.flatMap((c) => c.steps.map((s) => s.expected.class)));
		expect([...classes].sort()).toEqual([
			"operator",
			"operator_history",
			"other",
			"system_notice",
		]);
		expect(cases.length).toBeGreaterThan(25);
	});

	it.each(cases.map((c) => [c.name, c] as const))(
		"test_classify_when_%s_then_matches_golden",
		async (_name, c) => {
			const ctx = {
				pin:
					c.pin === null
						? null
						: { agentId: c.pin.agent_id, signingKey: c.pin.signing_key },
				selfAgentId: c.self_id,
				configDir: dir,
				now: () => Date.parse(c.now),
				warn: () => undefined,
			};
			for (const step of c.steps) {
				const verdict = await classifyShown(ctx, step.type, {
					rowId: step.row_id,
					fromAgentId: step.from_agent_id,
					encryptionVersion: step.encryption_version,
					encryptedPayload: step.encrypted_payload,
					result: resultOf(step),
					contextOnly: step.context_only,
					rendersText: step.renders_text,
				});
				expect({ row: step.row_id, verdict }).toEqual({
					row: step.row_id,
					verdict: {
						senderClass: step.expected.class,
						reason: step.expected.reason,
					},
				});
			}
		},
	);
});
