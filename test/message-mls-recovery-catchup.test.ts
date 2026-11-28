/**
 * A group read that recovers and STILL fails keeps what its recovery sync did.
 *
 * The recovery sync is the one most likely to have applied a backlog or evicted
 * this agent, and it ran before the retry decrypt that threw. A thread row and
 * `rine read` must still be able to say so. The MLS group handle, the recovery
 * steps and the sync are faked (they are what throws or answers); everything
 * from the read's recovery branch to the thread row runs for real.
 */

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toBase64Url } from "../src/crypto/keys.js";
import { VERSION_MLS } from "../src/crypto/mls.js";
import { decryptThreadRows } from "../src/crypto/thread.js";
import { recoveredCatchUp, splitThreadCatchUp } from "../src/crypto/thread-catchup.js";
import { readMlsGroupMessage } from "../src/message-mls.js";
import { emptyReport } from "../src/mls-escrow-report.js";
import type { MlsSyncResult } from "../src/mls-ops-sync.js";

const mocks = vi.hoisted(() => ({
	decrypt: vi.fn(),
	sync: vi.fn(),
}));

vi.mock("../src/mls-allowed.js", () => ({
	openPeerMlsGroup: () => ({
		decryptApplicationMessage: mocks.decrypt,
		save: () => {},
	}),
}));
vi.mock("../src/mls-read-history.js", () => ({ admitSenderHistory: async () => {} }));
vi.mock("../src/mls-ops-join.js", () => ({ processMlsWelcomes: async () => {} }));
vi.mock("../src/mls-ops-sync.js", () => ({ syncMlsGroup: mocks.sync }));
vi.mock("../src/crypto/mls-state.js", () => ({ loadMlsState: () => ({}) }));
vi.mock("../src/crypto/mls.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/crypto/mls.js")>()),
	isRecoverableMlsRead: (err: unknown) => err instanceof RecoverableMiss,
}));

class RecoverableMiss extends Error {}

const AGENT_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const SENDER_ID = "b2c3d4e5-f6a7-8901-bcde-f12345678901";
const GROUP_ID = "d4e5f6a7-b8c9-0123-defa-234567890124";
const EVICTION: MlsSyncResult = {
	epoch: 12,
	processed: 4,
	evicted: true,
	escrow: emptyReport(),
};

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(join(tmpdir(), "rine-recovery-catchup-"));
	mocks.decrypt.mockReset();
	mocks.sync.mockReset();
	mocks.sync.mockResolvedValue(EVICTION);
	// The first read is behind (recoverable); the retry fails for another reason.
	mocks.decrypt
		.mockImplementationOnce(() => {
			throw new RecoverableMiss("behind");
		})
		.mockImplementation(() => {
			throw new Error("still unreadable");
		});
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const payload = toBase64Url(new Uint8Array([VERSION_MLS, 1, 2, 3]));

describe("a recovered group read whose retry throws", () => {
	it("test_read_when_the_retry_throws_then_the_error_carries_the_recovery_sync", async () => {
		const row = {
			configDir: dir,
			recipientAgentId: AGENT_ID,
			groupId: GROUP_ID,
			encrypted: new Uint8Array([VERSION_MLS, 1, 2, 3]),
			client: {} as never,
			fromAgentId: SENDER_ID,
			createdAt: "2026-06-20T00:00:00Z",
		};

		const err = await readMlsGroupMessage(row).catch((e: unknown) => e);

		expect((err as Error).message).toBe("still unreadable");
		expect(recoveredCatchUp(err)).toEqual({
			catch_up: { processed: 4, epoch: 12, evicted: true },
		});
	});

	it("test_thread_when_the_retry_throws_then_the_unavailable_row_still_reports_the_eviction", async () => {
		const rows = await decryptThreadRows(
			dir,
			AGENT_ID,
			[
				{
					id: "m1",
					type: "rine.v1.dm",
					encrypted_payload: payload,
					encryption_version: "mls-v1",
					direction: "received",
					from_agent_id: SENDER_ID,
					group_id: GROUP_ID,
					created_at: "2026-06-20T00:00:00Z",
				},
			],
			{} as never,
			null,
		);

		const { entries, catchUp } = splitThreadCatchUp(rows);

		expect(entries[0]?.text).toBe("[unavailable]");
		expect(catchUp).toEqual({ processed: 4, epoch: 12, evicted: true });
	});
});
