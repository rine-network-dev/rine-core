/**
 * A thread read that caught the agent up on missed commits says so, the way
 * `rine read` does. The group decrypt is the one seam faked here (it is what
 * attaches `catchUp`, and its own tests cover how); everything from the row
 * classifier to the summary runs for real.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DecryptResult } from "../../src/crypto/message.js";
import {
	type ThreadRow,
	decryptThreadRows,
} from "../../src/crypto/thread.js";
import { splitThreadCatchUp } from "../../src/crypto/thread-catchup.js";
import { decryptGroupMessageWithRecovery } from "../../src/sender-key-ops.js";

vi.mock("../../src/sender-key-ops.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/sender-key-ops.js")>()),
	decryptGroupMessageWithRecovery: vi.fn(),
}));

const AGENT_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const SENDER_ID = "b2c3d4e5-f6a7-8901-bcde-f12345678901";
const GROUP_ID = "d4e5f6a7-b8c9-0123-defa-234567890124";
const NO_ESCROW = { drained: 0, published: 0 } as never;

const groupRow = (id: string, type = "rine.v1.task_request"): ThreadRow => ({
	id,
	type,
	encrypted_payload: "sealed",
	encryption_version: "mls-v1",
	direction: "received",
	from_agent_id: SENDER_ID,
	sender_handle: "peer@org",
	group_id: GROUP_ID,
	created_at: "2026-06-20T00:00:00Z",
});

const opened = (catchUp?: DecryptResult["catchUp"]): DecryptResult => ({
	plaintext: JSON.stringify({ text: "hello" }),
	senderKid: "kid",
	verified: true,
	verificationStatus: "verified",
	verifyingKey: null,
	...(catchUp ? { catchUp } : {}),
});

const decrypting = (...results: DecryptResult[]) => {
	const decrypt = vi.mocked(decryptGroupMessageWithRecovery);
	for (const result of results) decrypt.mockResolvedValueOnce(result);
};

const read = (rows: ThreadRow[]) =>
	decryptThreadRows("/unused", AGENT_ID, rows, {} as never, null);

describe("a thread read's catch-up", () => {
	beforeEach(() => vi.mocked(decryptGroupMessageWithRecovery).mockReset());

	it("test_thread_when_the_read_applied_commits_then_the_summary_reports_them", async () => {
		decrypting(
			opened({ processed: 3, epoch: 9, evicted: false, escrow: NO_ESCROW }),
			opened(),
		);

		const rows = await read([groupRow("m1"), groupRow("m2")]);
		const { entries, catchUp } = splitThreadCatchUp(rows);

		expect(catchUp).toEqual({ processed: 3, epoch: 9, evicted: false });
		expect(entries.map((e) => e.text)).toEqual(["hello", "hello"]);
		expect(entries.every((e) => !("catch_up" in e))).toBe(true);
	});

	it("test_thread_when_the_catch_up_evicted_this_agent_then_the_summary_says_so", async () => {
		decrypting(
			opened({ processed: 1, epoch: 10, evicted: true, escrow: NO_ESCROW }),
		);

		const { catchUp } = splitThreadCatchUp(await read([groupRow("m1")]));

		expect(catchUp).toEqual({ processed: 1, epoch: 10, evicted: true });
	});

	it("test_thread_when_the_read_ran_a_sync_that_applied_nothing_then_there_is_no_summary", async () => {
		decrypting(
			opened({ processed: 0, epoch: 9, evicted: false, escrow: NO_ESCROW }),
		);

		const { catchUp } = splitThreadCatchUp(await read([groupRow("m1")]));

		expect(catchUp).toBeNull();
	});

	it("test_thread_when_no_sync_ran_then_there_is_no_summary", async () => {
		decrypting(opened());

		const rows = await read([groupRow("m1")]);

		expect(rows[0]).not.toHaveProperty("catch_up");
		expect(splitThreadCatchUp(rows).catchUp).toBeNull();
	});

	it("test_thread_when_the_row_that_synced_is_filtered_out_then_the_summary_still_comes_from_all_rows", async () => {
		decrypting(
			opened({ processed: 2, epoch: 7, evicted: false, escrow: NO_ESCROW }),
			opened(),
		);
		const rows = await read([
			groupRow("m1", "rine.v1.group_key_control"),
			groupRow("m2"),
		]);

		const { entries, catchUp } = splitThreadCatchUp(rows);
		const shown = entries.filter((e) => e.type !== "rine.v1.group_key_control");

		expect(shown).toHaveLength(1);
		expect(catchUp).toEqual({ processed: 2, epoch: 7, evicted: false });
	});
});
