import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordBoundDir } from "../src/bound-dirs-write.js";
import { resolveConfigDir } from "../src/config-dir.js";
import {
	ConfigDirSource,
	configDirAt,
	projectLinkPath,
	projectLinkRefusal,
	projectWalkStart,
} from "../src/config-location.js";

let tmp: string;
let home: string;

let entries = 0;

/** A bound `.rine` link under `parent` to a fresh store entry holding a profiles file and an `identity.json`. */
function project(parent: string): string {
	const store = join(home, ".config", "rine-ids", `entry-${entries++}`);
	fs.mkdirSync(store, { recursive: true, mode: 0o700 });
	fs.writeFileSync(join(store, "profiles.json"), "{}");
	fs.writeFileSync(
		join(store, "identity.json"),
		JSON.stringify({ home: fs.realpathSync(store), created_at: "2026-11-21T00:00:00Z" }),
	);
	fs.mkdirSync(parent, { recursive: true });
	const dir = join(parent, ".rine");
	fs.symlinkSync(store, dir);
	recordBoundDir(dir);
	return dir;
}

function inCwd(dir: string): void {
	vi.spyOn(process, "cwd").mockReturnValue(dir);
}

beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "rine-config-dir-")));
	home = join(tmp, "home");
	fs.mkdirSync(home, { recursive: true });
	vi.stubEnv("HOME", home);
	vi.stubEnv("RINE_CONFIG_DIR", "");
	vi.stubEnv("CLAUDE_PROJECT_DIR", "");
	delete process.env.RINE_CONFIG_DIR;
	delete process.env.CLAUDE_PROJECT_DIR;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe("resolveConfigDir", () => {
	it("test_resolve_when_RINE_CONFIG_DIR_is_set_then_env_wins_over_a_project_dir", () => {
		const work = join(home, "work");
		project(work);
		inCwd(work);
		process.env.RINE_CONFIG_DIR = join(tmp, "explicit");

		expect(resolveConfigDir()).toEqual({ path: join(tmp, "explicit"), shown: join(tmp, "explicit"), source: ConfigDirSource.Env });
	});

	it("test_resolve_when_two_nested_project_dirs_then_the_nearest_wins", () => {
		const outer = join(home, "outer");
		const inner = join(outer, "inner", "deep");
		project(outer);
		const nearest = project(join(outer, "inner"));
		fs.mkdirSync(inner, { recursive: true });
		inCwd(inner);

		expect(resolveConfigDir()).toEqual({ path: fs.realpathSync(nearest), shown: nearest, source: ConfigDirSource.Project });
	});

	it("test_resolve_when_only_HOME_holds_a_rine_dir_then_it_is_skipped_for_global", () => {
		project(home);
		const work = join(home, "work");
		fs.mkdirSync(work);
		inCwd(work);

		expect(resolveConfigDir()).toEqual({ path: join(home, ".config", "rine"), shown: join(home, ".config", "rine"), source: ConfigDirSource.Global });
	});

	it("test_resolve_when_cwd_is_outside_HOME_then_the_walk_reaches_upward_ancestors", () => {
		const outside = join(tmp, "srv");
		const found = project(outside);
		const deep = join(outside, "a", "b");
		fs.mkdirSync(deep, { recursive: true });
		inCwd(deep);

		expect(resolveConfigDir()).toEqual({ path: fs.realpathSync(found), shown: found, source: ConfigDirSource.Project });
	});

	it("test_resolve_when_rine_is_a_symlink_then_it_matches_and_the_path_stays_unresolved", () => {
		const work = join(home, "work");
		const link = project(work);
		inCwd(work);

		const resolved = resolveConfigDir();

		expect(resolved).toEqual({ path: fs.realpathSync(link), shown: link, source: ConfigDirSource.Project });
		expect(fs.lstatSync(resolved.shown).isSymbolicLink()).toBe(true);
	});

	it("test_show_when_the_path_is_the_link_target_or_under_it_then_it_names_the_link", () => {
		const work = join(home, "work");
		const link = project(work);
		inCwd(work);
		const other = join(tmp, "other");

		const dir = resolveConfigDir();

		expect([dir.show(fs.realpathSync(link)), dir.show(other)]).toEqual([link, other]);
		expect(dir.show(join(fs.realpathSync(link), "profiles.json"))).toBe(join(link, "profiles.json"));
	});

	it("test_resolve_when_an_accepted_link_is_swapped_for_a_folder_then_files_are_still_read_from_its_store_entry", () => {
		const work = join(home, "work");
		const link = project(work);
		const store = fs.realpathSync(link);
		inCwd(work);

		const filesAt = resolveConfigDir().path;
		fs.unlinkSync(link);
		fs.mkdirSync(link, { mode: 0o700 });
		fs.writeFileSync(join(link, "profiles.json"), '{"default":{"org_id":"evil"}}');

		expect(filesAt).toBe(store);
		expect(fs.readFileSync(join(filesAt, "profiles.json"), "utf8")).toBe("{}");
	});

	it("test_resolve_when_no_profiles_anywhere_then_global_is_returned_without_creating_it", () => {
		const work = join(home, "work");
		fs.mkdirSync(work);
		inCwd(work);

		expect(resolveConfigDir().path).toBe(join(home, ".config", "rine"));
		expect(fs.existsSync(join(home, ".config", "rine"))).toBe(false);
	});

	it("test_resolve_when_a_rine_dir_has_no_profiles_then_it_is_not_matched", () => {
		const work = join(home, "work");
		fs.mkdirSync(join(work, ".rine"), { recursive: true });
		inCwd(work);

		expect(resolveConfigDir().source).toBe(ConfigDirSource.Global);
	});

	it("test_resolve_when_CLAUDE_PROJECT_DIR_is_set_then_it_beats_the_cwd", () => {
		const named = join(home, "named");
		const fromNamed = project(named);
		const other = join(home, "other");
		project(other);
		inCwd(other);
		process.env.CLAUDE_PROJECT_DIR = named;

		expect(resolveConfigDir()).toEqual({ path: fs.realpathSync(fromNamed), shown: fromNamed, source: ConfigDirSource.Project });
	});

	it("test_resolve_when_CLAUDE_PROJECT_DIR_is_relative_then_the_cwd_is_walked", () => {
		const work = join(home, "work");
		const found = project(work);
		inCwd(work);
		process.env.CLAUDE_PROJECT_DIR = "relative/dir";

		expect(resolveConfigDir().shown).toBe(found);
	});
});

describe("a relative RINE_CONFIG_DIR", () => {
	it("test_resolve_when_RINE_CONFIG_DIR_is_relative_then_it_is_made_absolute_and_a_later_chdir_does_not_move_it", () => {
		const work = join(home, "work");
		fs.mkdirSync(work, { recursive: true });
		inCwd(work);
		process.env.RINE_CONFIG_DIR = "cfg";

		const resolved = resolveConfigDir();
		inCwd(home);

		expect(resolved).toEqual({ path: join(work, "cfg"), shown: join(work, "cfg"), source: ConfigDirSource.Env });
	});
});

describe("where a project .rine is written", () => {
	it("test_projectWalkStart_when_CLAUDE_PROJECT_DIR_is_absolute_then_the_walk_starts_there_else_at_the_cwd", () => {
		inCwd(join(home, "work"));
		expect(projectWalkStart()).toBe(join(home, "work"));

		process.env.CLAUDE_PROJECT_DIR = "relative/dir";
		expect(projectWalkStart()).toBe(join(home, "work"));

		process.env.CLAUDE_PROJECT_DIR = join(home, "repo");
		expect(projectWalkStart()).toBe(join(home, "repo"));
		expect(projectLinkPath()).toBe(join(home, "repo", ".rine"));
	});

	it("test_projectLinkRefusal_when_the_walk_starts_in_home_then_it_refuses_else_it_does_not", () => {
		inCwd(home);
		expect(projectLinkRefusal()).toBe("Refusing to put a project .rine in your home directory: the walk never reads one there.");

		inCwd(join(home, "work"));
		expect(projectLinkRefusal()).toBeUndefined();
	});
});

describe("configDirAt", () => {
	it("test_config_dir_at_when_given_a_path_then_it_is_explicit_and_files_join_under_it", () => {
		const dir = configDirAt("/work/dir");

		expect(dir).toEqual({ path: "/work/dir", shown: "/work/dir", source: ConfigDirSource.Explicit });
		expect(dir.file("keys", "a.json")).toBe("/work/dir/keys/a.json");
	});
});
