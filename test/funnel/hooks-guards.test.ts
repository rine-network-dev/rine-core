// createHook and deleteHook never touch a secret they could not put back, never run
// twice at once for one name, and never act on a name the server would refuse.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	HookCreateInProgressError,
	HookSecretPurgeError,
	HookSecretStoreError,
} from "../../src/funnel/hook-errors.js";
import {
	hookSecretPath,
	saveHookSecret,
} from "../../src/funnel/hook-key-store.js";
import {
	createHook,
	deleteHook,
	listHooks,
} from "../../src/funnel/hooks.js";

const AGENT_ID = "11111111-2222-3333-4444-555555555555";
const CREATED = {
	hook_name: "github",
	hostname: "github.a1b2c3d4e5.hook.rine.network",
	active: true,
	created_at: "2026-10-17T00:00:00Z",
	control_ws_url: "wss://rine.network/funnel/ws",
	termination: "zero_trust",
	agent_id: AGENT_ID,
};

let cfg: string;
beforeEach(() => {
	cfg = fs.mkdtempSync(join(tmpdir(), "rine-hooks-guards-"));
});
afterEach(() => {
	fs.rmSync(cfg, { recursive: true, force: true });
});

/** A POST that stays in flight until `release` runs. */
function heldPost() {
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const post = vi.fn(async () => {
		await gate;
		return CREATED;
	});
	return { post, release: () => release() };
}

/** A create lock written a second ago by `pid` on `host`, as a create that died leaves it. */
function plantCreateLock(host: string, pid: number): string {
	const lock = `${hookSecretPath(cfg, AGENT_ID, "github")}.lock`;
	fs.mkdirSync(dirname(lock), { recursive: true });
	fs.writeFileSync(
		lock,
		JSON.stringify({ pid, host, acquired_at: Date.now(), token: "t" }),
	);
	return lock;
}

/** The pid of a process that has already exited. */
function deadPid(): number {
	const child = spawnSync(process.execPath, ["-e", ""]);
	if (child.pid === undefined) throw new Error("could not start a child");
	return child.pid;
}

describe("createHook guards", () => {
	it("test_createHook_nameTooShort_throwsTypeErrorBeforeAnyWrite", async () => {
		const post = vi.fn(async () => CREATED);
		await expect(createHook({ post }, cfg, AGENT_ID, "ab")).rejects.toThrow(
			TypeError,
		);
		expect(post).not.toHaveBeenCalled();
		expect(fs.existsSync(join(cfg, "funnel"))).toBe(false);
	});

	it("test_createHook_failedPost_restoresThePriorBytesExactly", async () => {
		const prior = new TextEncoder().encode(`${"c".repeat(64)}\n\n`);
		saveHookSecret(cfg, AGENT_ID, "github", prior);
		const post = vi.fn(async () => {
			throw new Error("500");
		});
		await expect(createHook({ post }, cfg, AGENT_ID, "github")).rejects.toThrow(
			"500",
		);
		expect(fs.readFileSync(hookSecretPath(cfg, AGENT_ID, "github"))).toEqual(
			Buffer.from(prior),
		);
	});

	it("test_createHook_existingSecretUnreadable_abortsBeforeWriteOrPost", async () => {
		saveHookSecret(cfg, AGENT_ID, "github", new Uint8Array([0xff, 0xfe]));
		const post = vi.fn(async () => CREATED);
		await expect(
			createHook({ post }, cfg, AGENT_ID, "github"),
		).rejects.toBeInstanceOf(HookSecretStoreError);
		expect(post).not.toHaveBeenCalled();
		expect(
			fs.readFileSync(hookSecretPath(cfg, AGENT_ID, "github")),
		).toEqual(Buffer.from([0xff, 0xfe]));
	});

	it("test_createHook_secondCreateOfTheSameName_failsFastWhileTheFirstRuns", async () => {
		const { post: slow, release } = heldPost();
		const first = createHook({ post: slow }, cfg, AGENT_ID, "github");
		await vi.waitFor(() => expect(slow).toHaveBeenCalled());
		const post = vi.fn(async () => CREATED);
		await expect(
			createHook({ post }, cfg, AGENT_ID, "github"),
		).rejects.toBeInstanceOf(HookCreateInProgressError);
		expect(post).not.toHaveBeenCalled();
		release();
		await first;
		await expect(
			createHook({ post }, cfg, AGENT_ID, "github"),
		).resolves.toBeDefined();
	});

	it("test_createHook_whenTheLockHolderDiedOnThisHost_takesTheLockOverAtOnce", async () => {
		plantCreateLock(hostname(), deadPid());
		await expect(
			createHook({ post: vi.fn(async () => CREATED) }, cfg, AGENT_ID, "github"),
		).resolves.toBeDefined();
	});

	it.each([
		["holder-alive-here", hostname(), process.pid],
		["holder-on-another-host", "another-host", 0x7ffffffe],
	])("test_createHook_whenTheLockHolderMayBeAlive_%s_keepsAYoungLock", async (_label, host, pid) => {
		const lock = plantCreateLock(host, pid);
		await expect(
			createHook({ post: vi.fn(async () => CREATED) }, cfg, AGENT_ID, "github"),
		).rejects.toThrow(`the lock at ${lock} is a crashed create's`);
		expect(fs.existsSync(lock)).toBe(true);
	});

	it("test_createHook_differentNames_doNotBlockEachOther", async () => {
		const { post: slow, release } = heldPost();
		const first = createHook({ post: slow }, cfg, AGENT_ID, "github");
		await vi.waitFor(() => expect(slow).toHaveBeenCalled());
		await expect(
			createHook({ post: vi.fn(async () => CREATED) }, cfg, AGENT_ID, "gitlab"),
		).resolves.toBeDefined();
		release();
		await first;
	});
});

describe("listHooks guards", () => {
	it("test_listHooks_upperCaseAgentId_asksForTheCanonicalPath", async () => {
		const get = vi.fn(async () => ({ items: [], total: 0 }));
		await listHooks({ get }, AGENT_ID.toUpperCase());
		expect(get).toHaveBeenCalledWith(`/agents/${AGENT_ID}/funnel/hooks`, {});
	});
});

describe("deleteHook guards", () => {
	it("test_deleteHook_malformedName_throwsTypeErrorBeforeTheServerCall", async () => {
		const del = vi.fn(async () => {});
		await expect(
			deleteHook({ delete: del }, cfg, AGENT_ID, "../github"),
		).rejects.toThrow(TypeError);
		expect(del).not.toHaveBeenCalled();
	});

	it("test_deleteHook_twoCharacterLegacyName_stillReachesTheServer", async () => {
		const del = vi.fn(async () => {});
		await deleteHook({ delete: del }, cfg, AGENT_ID, "ab");
		expect(del).toHaveBeenCalledWith(`/agents/${AGENT_ID}/funnel/hooks/ab`);
	});

	it("test_deleteHook_whileACreateOfTheNameRuns_failsBeforeTheServerCallAndKeepsTheSecret", async () => {
		const { post: slow, release } = heldPost();
		const first = createHook({ post: slow }, cfg, AGENT_ID, "github");
		await vi.waitFor(() => expect(slow).toHaveBeenCalled());
		const del = vi.fn(async () => {});
		await expect(
			deleteHook({ delete: del }, cfg, AGENT_ID, "github"),
		).rejects.toBeInstanceOf(HookCreateInProgressError);
		expect(del).not.toHaveBeenCalled();
		release();
		const { storedAt } = await first;
		expect(fs.existsSync(storedAt)).toBe(true);
	});

	it("test_deleteHook_purgeFails_throwsHookSecretPurgeErrorNamingThePath", async () => {
		saveHookSecret(cfg, AGENT_ID, "github", "b".repeat(64));
		const dir = dirname(hookSecretPath(cfg, AGENT_ID, "github"));
		const del = vi.fn(async () => {
			fs.chmodSync(dir, 0o500);
		});
		try {
			const failure = await deleteHook(
				{ delete: del },
				cfg,
				AGENT_ID,
				"github",
			).catch((e: unknown) => e);
			expect(failure).toBeInstanceOf(HookSecretPurgeError);
			expect((failure as HookSecretPurgeError).path).toBe(
				hookSecretPath(cfg, AGENT_ID, "github"),
			);
		} finally {
			fs.chmodSync(dir, 0o700);
		}
	});
});
