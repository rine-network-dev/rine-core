// The hook-secret store's refusals: a path never leaves the agent dir, the dirs are
// 0700, and a stored secret is only ever overwritten when it can be put back.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HookSecretStoreError } from "../../src/funnel/hook-errors.js";
import {
	AGENT_ID_SENTENCE,
	funnelSecretDir,
	hookNameError,
	hookNamePatternError,
	hookSecretPath,
	loadHookSecret,
	saveHookSecret,
	snapshotHookSecret,
	sweepHookSecretTemps,
} from "../../src/funnel/hook-key-store.js";

const AGENT_ID = "11111111-2222-3333-4444-555555555555";
const SECRET = "ab".repeat(32);

describe("hook secret paths", () => {
	it("test_hookSecretPath_agentIdNotAUuid_throwsTypeError", () => {
		for (const bad of ["", "../escape", "not-a-uuid", `${AGENT_ID}/x`])
			expect(() => hookSecretPath("/cfg", bad, "github")).toThrow(
				AGENT_ID_SENTENCE,
			);
		expect(() => funnelSecretDir("/cfg", "../escape")).toThrow(TypeError);
	});

	it("test_hookSecretPath_upperCaseAgentId_isLowercased", () => {
		expect(hookSecretPath("/cfg", AGENT_ID.toUpperCase(), "github")).toBe(
			hookSecretPath("/cfg", AGENT_ID, "github"),
		);
	});

	it("test_hookSecretPath_nameBreaksTheServerPattern_throwsTypeError", () => {
		for (const bad of ["../x", "a/b", "A-b", "-ab", "a--b", "x".repeat(33), ""])
			expect(() => hookSecretPath("/cfg", AGENT_ID, bad)).toThrow(TypeError);
	});

	it("test_hookNames_twoCharacterName_isReachableButNotCreatable", () => {
		expect(hookNamePatternError("ab")).toBeNull();
		expect(hookNameError("ab")).toMatch(/at least 3/);
		expect(() => hookSecretPath("/cfg", AGENT_ID, "ab")).not.toThrow();
	});
});

describe("hook secret store on disk", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = fs.mkdtempSync(join(tmpdir(), "rine-hook-guards-"));
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("test_saveHookSecret_existingLooseDirs_areTightenedTo0700", () => {
		const dir = funnelSecretDir(cfg, AGENT_ID);
		fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
		fs.chmodSync(join(cfg, "funnel"), 0o755);
		fs.chmodSync(dir, 0o755);
		saveHookSecret(cfg, AGENT_ID, "github", SECRET);
		expect(fs.statSync(join(cfg, "funnel")).mode & 0o777).toBe(0o700);
		expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
	});

	it("test_snapshotHookSecret_noFile_isUndefined", () => {
		expect(snapshotHookSecret(cfg, AGENT_ID, "github")).toBeUndefined();
	});

	it("test_snapshotHookSecret_storedSecret_returnsTheExactBytes", () => {
		const bytes = new TextEncoder().encode(`${SECRET}\n`);
		saveHookSecret(cfg, AGENT_ID, "github", bytes);
		const snapshot = snapshotHookSecret(cfg, AGENT_ID, "github");
		expect(Buffer.from(snapshot ?? []).equals(Buffer.from(bytes))).toBe(true);
	});

	it("test_snapshotHookSecret_bytesNotUtf8_throwsStoreError", () => {
		saveHookSecret(cfg, AGENT_ID, "github", new Uint8Array([0xff, 0xfe, 0x00]));
		expect(() => snapshotHookSecret(cfg, AGENT_ID, "github")).toThrow(
			HookSecretStoreError,
		);
		expect(() => snapshotHookSecret(cfg, AGENT_ID, "github")).toThrow(
			/not valid UTF-8/,
		);
	});

	it("test_snapshotHookSecret_pathIsADirectory_throwsStoreError", () => {
		fs.mkdirSync(hookSecretPath(cfg, AGENT_ID, "github"), { recursive: true });
		expect(() => snapshotHookSecret(cfg, AGENT_ID, "github")).toThrow(
			HookSecretStoreError,
		);
	});

	it("test_snapshotHookSecret_pathIsAFifo_throwsWithoutHanging", () => {
		const path = hookSecretPath(cfg, AGENT_ID, "github");
		fs.mkdirSync(dirname(path), { recursive: true });
		execFileSync("mkfifo", [path]);
		expect(() => snapshotHookSecret(cfg, AGENT_ID, "github")).toThrow(
			HookSecretStoreError,
		);
		expect(loadHookSecret(cfg, AGENT_ID, "github")).toBeUndefined();
	});

	it("test_sweepHookSecretTemps_removesOnlyThisHooksCrashedTemps", () => {
		const dir = funnelSecretDir(cfg, AGENT_ID);
		fs.mkdirSync(dir, { recursive: true });
		const stale = "github.secret.0123456789abcdef.tmp";
		const keep = [
			"other.secret.0123456789abcdef.tmp",
			"github.secret",
			"github.secret.notes.tmp",
		];
		fs.writeFileSync(join(dir, stale), "x");
		for (const name of keep) fs.writeFileSync(join(dir, name), "x");
		sweepHookSecretTemps(cfg, AGENT_ID, "github");
		expect(fs.readdirSync(dir).sort()).toEqual([...keep].sort());
	});

	it("test_sweepHookSecretTemps_noAgentDir_isANoOp", () => {
		expect(() => sweepHookSecretTemps(cfg, AGENT_ID, "github")).not.toThrow();
	});
});
