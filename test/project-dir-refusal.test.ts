// What the shared vectors (project-dir-vectors.test.ts) cannot say: the notice,
// the walk past an unbound refused dir, the refusal a bound one throws, no git call, and stubbed owners.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordBoundDir } from "../src/bound-dirs-write.js";
import { resolveConfigDir } from "../src/config-dir.js";
import { ConfigDirSource } from "../src/config-location.js";
import { IDENTITY_FILE } from "../src/identity-record.js";
import { noticeRefusedProjectDir } from "../src/project-dir-check.js";
import { ADOPT_COMMAND, ProjectDirRefusalCode, ProjectDirRefusedError, refusalText } from "../src/project-dir-refusal.js";

const realGetuid = process.getuid;
let tmp: string;
let home: string;
let work: string;
let stderr: { mock: { calls: unknown[][] } };

interface Made {
	noIdentity?: boolean;
	handle?: string;
	/** Leave it out of the registry, as a clone would be. */
	unbound?: boolean;
}

/** An identity dir: private, with a profile and an `identity.json`. */
function identityDir(dir: string, made: Made = {}): string {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const profile = { org_id: "org-1", principal: "agent:agent-1", agent_id: "agent-1" };
	fs.writeFileSync(join(dir, "profiles.json"), JSON.stringify({ default: profile }));
	if (!made.noIdentity) {
		const identity = {
			home: fs.realpathSync(dir),
			created_at: "2026-11-21T00:00:00Z",
			...(made.handle !== undefined && { handle: made.handle }),
		};
		fs.writeFileSync(join(dir, IDENTITY_FILE), JSON.stringify(identity));
	}
	return dir;
}

let entries = 0;
const storeEntry = (made: Made = {}) => identityDir(join(home, ".config", "rine-ids", `entry-${entries++}`), made);

/** A project `.rine` as a user makes it: a link to a store entry, recorded in the registry. */
function projectDir(parent: string, made: Made = {}): string {
	fs.mkdirSync(parent, { recursive: true });
	const link = join(parent, ".rine");
	fs.symlinkSync(storeEntry(made), link);
	if (!made.unbound) recordBoundDir(link);
	return link;
}
const refusedBy = (): ProjectDirRefusedError["refused"] => {
	try {
		resolveConfigDir();
	} catch (error) {
		if (error instanceof ProjectDirRefusedError) return error.refused;
		throw error;
	}
	throw new Error("the walk was not refused");
};
const noticed = () => stderr.mock.calls.map((call) => String(call[0])).join("");

beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "rine-project-refusal-")));
	home = join(tmp, "home");
	work = join(home, "work");
	fs.mkdirSync(work, { recursive: true });
	vi.stubEnv("HOME", home);
	delete process.env.RINE_CONFIG_DIR;
	delete process.env.CLAUDE_PROJECT_DIR;
	vi.spyOn(process, "cwd").mockReturnValue(work);
	stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
	process.getuid = realGetuid;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe("a project .rine the walk will not adopt", () => {
	it("test_resolve_when_a_bound_symlink_is_owned_by_another_user_then_it_is_refused_though_its_target_is_mine", () => {
		const link = projectDir(work);
		const realLstat = fs.lstatSync;
		vi.spyOn(fs, "lstatSync").mockImplementation(((path: fs.PathLike, options?: object) => {
			const stat = realLstat(path, options as never) as unknown as fs.BigIntStats;
			return String(path) === link ? Object.assign(stat, { uid: stat.uid + 1n }) : stat;
		}) as typeof fs.lstatSync);

		expect(refusedBy()).toEqual({ dir: link, code: ProjectDirRefusalCode.ForeignOwner, reason: refusalText("foreign_owner") });
	});

	it("test_resolve_when_a_bound_identity_json_is_owned_by_another_user_then_it_is_refused", () => {
		const dir = projectDir(work);
		const file = join(fs.realpathSync(dir), IDENTITY_FILE);
		const realLstat = fs.lstatSync;
		vi.spyOn(fs, "lstatSync").mockImplementation(((path: fs.PathLike, options?: object) => {
			const stat = realLstat(path, options as never) as fs.Stats;
			return String(path) === file ? Object.assign(stat, { uid: stat.uid + 1 }) : stat;
		}) as typeof fs.lstatSync);

		expect(refusedBy()).toEqual({ dir, code: ProjectDirRefusalCode.BadIdentity, reason: refusalText("bad_identity") });
	});

	it("test_resolve_when_a_link_to_a_bound_identity_is_refused_then_the_notice_says_also_bound_and_claims_no_copy", () => {
		const original = projectDir(join(home, "original"));
		fs.symlinkSync(fs.realpathSync(original), join(work, ".rine"));

		resolveConfigDir();

		expect(noticed()).toContain(`(the identity it links to is also bound at ${original})`);
		expect(noticed()).not.toContain("copied from");
	});

	it("test_resolve_when_an_unbound_dir_is_refused_then_the_notice_names_its_identity_and_adopt", () => {
		const dir = projectDir(work, { unbound: true, handle: "ops\u001b]0;x\u0007@acme.rine.network" });

		resolveConfigDir();

		expect(noticed()).toContain(`${dir}: ${refusalText("not_bound")}`);
		expect(noticed()).toContain("handle ops@acme.rine.network, agent agent-1, org org-1");
		expect(noticed()).toContain(`${ADOPT_COMMAND} --confirm <handle>`);
		expect(noticed()).not.toContain("\u001b");
	});

	it("test_resolve_when_a_cloned_repo_ships_a_real_folder_then_the_notice_names_it_and_adopt", () => {
		const dir = identityDir(join(work, ".rine"), { handle: "ops@acme.rine.network" });

		resolveConfigDir();

		expect(noticed()).toContain(`${dir}: ${refusalText("not_linked")}`);
		expect(noticed()).toContain(`If you made it, run \`${ADOPT_COMMAND} --confirm <handle>\``);
	});

	it("test_resolve_when_the_registry_is_unreadable_then_it_refuses_with_the_d41_message", () => {
		const dir = projectDir(work, { unbound: true });
		fs.mkdirSync(join(home, ".config", "rine"), { recursive: true });
		fs.writeFileSync(join(home, ".config", "rine", "bound-dirs.json"), "not json", { mode: 0o600 });

		expect(() => resolveConfigDir()).toThrow(
			`The project config dir ${dir} cannot be used: the list of bound project dirs cannot be read (~/.config/rine/bound-dirs.json). Fix or remove that file, then run \`rine identity bind <name>\` again.`,
		);
		expect(noticed()).toBe("");
	});

	it("test_notice_when_a_refusal_names_a_code_then_the_sentence_is_the_one_refusalText_gives", () => {
		const dir = projectDir(work);

		noticeRefusedProjectDir({ dir, code: ProjectDirRefusalCode.Writable, reason: refusalText("writable") });

		expect(noticed()).toContain(`${dir}: ${refusalText("writable")}. It names `);
	});

	it("test_resolve_when_the_refused_dir_records_nothing_then_the_notice_says_so", () => {
		const dir = projectDir(work, { noIdentity: true, unbound: true });
		fs.writeFileSync(join(dir, "profiles.json"), "{}");

		resolveConfigDir();

		expect(noticed()).toContain("handle (none recorded), agent (none recorded), org (none recorded)");
	});

	it("test_resolve_when_the_project_dir_sits_in_a_repo_with_a_hostile_git_config_then_no_command_runs", () => {
		projectDir(work);
		const marker = join(tmp, "PWNED");
		execFileSync("git", ["init", "-q"], { cwd: work });
		execFileSync("git", ["config", "core.fsmonitor", `touch ${marker}`], { cwd: work });

		expect(resolveConfigDir().source).toBe(ConfigDirSource.Project);
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("test_resolve_when_a_nearer_dir_is_refused_then_the_walk_adopts_a_sound_parent", () => {
		const parent = projectDir(join(home, "outer"));
		const deep = join(home, "outer", "inner");
		fs.mkdirSync(deep, { recursive: true });
		const refused = projectDir(deep, { noIdentity: true, unbound: true });
		vi.spyOn(process, "cwd").mockReturnValue(deep);

		const resolved = resolveConfigDir();

		expect(resolved.shown).toBe(parent);
		expect(resolved.refused).toEqual([{ dir: refused, code: ProjectDirRefusalCode.NoIdentity, reason: refusalText("no_identity") }]);
	});

	it("test_resolve_when_the_same_dir_is_refused_twice_then_the_notice_prints_once", () => {
		projectDir(work, { noIdentity: true, unbound: true });

		resolveConfigDir();
		resolveConfigDir();

		expect(noticed().match(/ignoring the project config dir/g)).toHaveLength(1);
	});

	it("test_resolve_when_a_bound_symlink_targets_a_writable_store_then_the_target_is_judged_and_refused", () => {
		const link = projectDir(work);
		fs.chmodSync(fs.realpathSync(link), 0o777);

		expect(refusedBy()).toEqual({ dir: link, code: ProjectDirRefusalCode.Writable, reason: refusalText("writable") });
	});

	it("test_resolve_when_a_bound_dir_is_refused_then_the_error_names_the_dir_the_sentence_and_the_fix", () => {
		const link = projectDir(work);
		fs.chmodSync(fs.realpathSync(link), 0o777);

		expect(() => resolveConfigDir()).toThrow(
			`The project config dir ${link} is bound here but cannot be used: ${refusalText("writable")}. Make it yours and private (chmod 700), or run \`rine identity unbind\` here.`,
		);
	});

	it("test_resolve_when_a_bound_link_is_repointed_then_the_error_names_both_store_entries", () => {
		const link = projectDir(work);
		const bound = fs.readlinkSync(link);
		const other = storeEntry();
		fs.unlinkSync(link);
		fs.symlinkSync(other, link);

		expect(refusedBy()).toEqual({
			dir: link,
			code: ProjectDirRefusalCode.PinMismatch,
			reason: refusalText("pin_mismatch", { boundTo: bound.split("/").pop() as string, linksTo: other.split("/").pop() as string }),
			bound_to: bound.split("/").pop(),
		});
	});

	it("test_refusalText_when_pin_mismatch_is_asked_without_the_entries_then_it_throws", () => {
		expect(() => (refusalText as (code: string) => string)("pin_mismatch")).toThrow(TypeError);
	});
});
