import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configDirAt } from "../src/config-location.js";
import { writeIdentityFile } from "../src/identity-file.js";
import {
	IDENTITY_FILE,
	IdentityFileError,
	checkIdentityCopy,
	readIdentityFile,
} from "../src/identity-record.js";
import { resolveOwnerDir } from "../src/owner.js";

let tmp: string;
let dir: string;

beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "rine-identity-")));
	dir = join(tmp, "store", "ops");
	fs.mkdirSync(dir, { recursive: true });
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

const created = (home: string, extra: { owner_dir?: string; handle?: string } = {}) => ({
	home,
	created_at: "2026-11-20T00:00:00Z",
	...extra,
});

describe("identity.json", () => {
	it("test_identity_file_when_written_then_reads_back_the_same_fields_at_0600", () => {
		const identity = created(dir, { owner_dir: join(tmp, "owner"), handle: "ops@acme.rine.network" });

		writeIdentityFile(dir, identity);

		expect(readIdentityFile(dir)).toEqual(identity);
		expect(fs.statSync(join(dir, IDENTITY_FILE)).mode & 0o777).toBe(0o600);
	});

	it("test_identity_file_when_absent_then_reads_as_undefined", () => {
		expect(readIdentityFile(dir)).toBeUndefined();
		expect(checkIdentityCopy(dir)).toBeUndefined();
	});

	it("test_identity_file_when_the_dir_path_is_a_file_then_reads_as_undefined", () => {
		const notADir = join(tmp, "plain-file");
		fs.writeFileSync(notADir, "");

		expect(readIdentityFile(notADir)).toBeUndefined();
	});

	it.each([
		["not JSON", "{"],
		["an array", "[]"],
		["a missing home", JSON.stringify({ created_at: "x" })],
		["a relative home", JSON.stringify({ home: "rel", created_at: "x" })],
		["a relative owner_dir", JSON.stringify({ home: "/h", created_at: "x", owner_dir: "o" })],
		["a non-string handle", JSON.stringify({ home: "/h", created_at: "x", handle: 1 })],
	])("test_identity_file_when_%s_then_throws_naming_the_path", (_label, raw) => {
		fs.writeFileSync(join(dir, IDENTITY_FILE), raw);

		expect(() => readIdentityFile(dir)).toThrow(IdentityFileError);
		expect(() => readIdentityFile(dir)).toThrow(join(dir, IDENTITY_FILE));
	});
});

describe("checkIdentityCopy", () => {
	beforeEach(() => writeIdentityFile(dir, created(dir)));

	it("test_copy_check_when_the_original_dir_then_not_a_copy", () => {
		expect(checkIdentityCopy(dir)).toBeUndefined();
	});

	it("test_copy_check_when_copied_with_cp_r_then_names_the_origin", () => {
		const copy = join(tmp, "project", ".rine");
		fs.cpSync(dir, copy, { recursive: true });

		expect(checkIdentityCopy(copy)).toEqual({ copiedFrom: dir });
	});

	it("test_copy_check_when_a_symlinked_rine_points_at_the_store_then_not_a_copy", () => {
		const project = join(tmp, "project");
		fs.mkdirSync(project);
		fs.symlinkSync(dir, join(project, ".rine"));

		expect(checkIdentityCopy(join(project, ".rine"))).toBeUndefined();
	});
});

describe("resolveOwnerDir and the owner hint", () => {
	beforeEach(() => {
		vi.stubEnv("HOME", join(tmp, "home"));
		vi.stubEnv("RINE_OWNER_DIR", "");
		delete process.env.RINE_OWNER_DIR;
	});

	it("test_owner_dir_when_no_env_and_no_hint_then_the_default", () => {
		expect(resolveOwnerDir(configDirAt(dir))).toBe(join(tmp, "home", ".config", "rine-owner"));
	});

	it("test_owner_dir_when_identity_json_names_one_then_the_hint", () => {
		const owner = join(tmp, "owners", "acme");
		writeIdentityFile(dir, created(dir, { owner_dir: owner }));

		expect(resolveOwnerDir(configDirAt(dir))).toBe(owner);
	});

	it("test_owner_dir_when_identity_json_is_a_dotfile_symlink_then_the_hint_is_followed", () => {
		const owner = join(tmp, "owners", "acme");
		const dotfiles = join(tmp, "dotfiles");
		fs.mkdirSync(dotfiles);
		writeIdentityFile(dotfiles, created(dir, { owner_dir: owner }));
		fs.symlinkSync(join(dotfiles, IDENTITY_FILE), join(dir, IDENTITY_FILE));

		expect(resolveOwnerDir(configDirAt(dir))).toBe(owner);
	});

	it("test_owner_dir_when_env_and_hint_both_set_then_env_wins", () => {
		writeIdentityFile(dir, created(dir, { owner_dir: join(tmp, "owners", "acme") }));
		process.env.RINE_OWNER_DIR = join(tmp, "explicit");

		expect(resolveOwnerDir(configDirAt(dir))).toBe(join(tmp, "explicit"));
	});

	it("test_owner_dir_when_the_hint_lies_inside_the_config_dir_then_it_is_refused", () => {
		writeIdentityFile(dir, created(dir, { owner_dir: join(dir, "owner") }));

		expect(() => resolveOwnerDir(configDirAt(dir))).toThrow(/runtime config directory/);
	});
});
