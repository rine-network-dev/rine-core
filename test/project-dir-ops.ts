// The setup ops of the shared project-dir vectors (fixtures/project-dir-vectors.json),
// applied in a throwaway $HOME. rine-sdk's tests/test_project_dir_vectors.py is the twin.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { recordBoundDir } from "../src/bound-dirs-write.js";
import { BOUND_DIRS_FILE, boundDirsPath } from "../src/bound-dirs.js";
import type { ConfigDir } from "../src/config-location.js";
import { IDENTITY_FILE, MAX_IDENTITY_BYTES } from "../src/identity-record.js";
import { type ProjectDirRefusalCode, ProjectDirRefusedError, refusalText } from "../src/project-dir-refusal.js";

/** The sentence a vector's refusal says, from the table the vectors file holds for both stacks. */
export const sentenceOf = (code: string): string => (FIXTURE.refusal_text as Record<string, string>)[code] as string;

export interface Op {
	op: string;
	at?: string;
	to?: string;
	identity?: string;
	home?: string;
	mode?: string;
	bytes?: string;
	nested?: number;
	entry?: Record<string, string>;
}

export const FIXTURE = JSON.parse(
	fs.readFileSync(new URL("./fixtures/project-dir-vectors.json", import.meta.url), "utf8"),
);

/** Owner-only, whatever umask the suite runs under: the code refuses a group-writable file. */
const PRIVATE = { mode: 0o600 };
const realGetuid = process.getuid;
let home: string;

/** The throwaway $HOME of the running test. */
export const vectorHome = () => home;

/** `path`, relative to the throwaway $HOME, made absolute. */
export const at = (path: string) => join(home, path);

/** Give each test of the file a fresh, symlink-free $HOME with no config-dir env override. */
export function useVectorHome(): void {
	beforeEach(() => {
		home = join(fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "rine-dir-vectors-"))), "home");
		fs.mkdirSync(home, { mode: 0o700 });
		vi.stubEnv("HOME", home);
		delete process.env.RINE_CONFIG_DIR;
		delete process.env.CLAUDE_PROJECT_DIR;
		vi.spyOn(process.stderr, "write").mockReturnValue(true);
	});
	afterEach(() => {
		process.getuid = realGetuid;
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		unlockHome();
		fs.rmSync(join(home, ".."), { recursive: true, force: true });
	});
}

/** Run the resolution from `cwd`, as another user when `uid` is `other`. */
export function runFrom(cwd: string, uid?: "other"): void {
	fs.mkdirSync(at(cwd), { recursive: true });
	vi.spyOn(process, "cwd").mockReturnValue(at(cwd));
	if (uid === "other") {
		const me = fs.statSync(home).uid;
		process.getuid = () => me + 1;
	}
}

function writeIdentity(dir: string, op: Op): void {
	const file = join(dir, IDENTITY_FILE);
	const record = JSON.stringify({
		home: op.home === undefined ? fs.realpathSync(dir) : at(op.home),
		created_at: "2026-11-21T00:00:00Z",
	});
	switch (op.identity ?? "valid") {
		case "none":
			return;
		case "empty-object":
			return fs.writeFileSync(file, "{}", PRIVATE);
		case "bad-utf8":
			return fs.writeFileSync(file, Buffer.concat([Buffer.from(record.slice(0, -2)), Buffer.from([0xff]), Buffer.from('"}')]), PRIVATE);
		case "directory":
			return fs.mkdirSync(file, { mode: 0o700 });
		case "oversize":
			return fs.writeFileSync(file, record + " ".repeat(MAX_IDENTITY_BYTES), PRIVATE);
		case "symlink":
			fs.writeFileSync(`${dir}-identity.json`, record, PRIVATE);
			return fs.symlinkSync(`${dir}-identity.json`, file);
		case "nested":
			return fs.writeFileSync(file, "[".repeat(op.nested as number), PRIVATE);
		default:
			return fs.writeFileSync(file, record, PRIVATE);
	}
}

function writeRegistry(bytes: string): void {
	fs.mkdirSync(at(".config/rine"), { recursive: true, mode: 0o700 });
	fs.writeFileSync(at(`.config/rine/${BOUND_DIRS_FILE}`), bytes, PRIVATE);
}

/** Set the raw registry entry at `key`. */
function setEntry(key: string, entry: Record<string, string>): void {
	const body = JSON.parse(fs.readFileSync(boundDirsPath(), "utf8"));
	body.dirs[key] = entry;
	writeRegistry(JSON.stringify(body));
}

/** What a vector expects the resolution to answer; paths are relative to the throwaway $HOME. */
export interface Outcome {
	source?: string;
	dir?: string;
	real_dir?: string;
	refused?: { dir: string; code: ProjectDirRefusalCode; copied_from?: string; also_bound_at?: string }[];
	/** The resolution throws a {@link ProjectDirRefusedError} for this dir, with this code. */
	throws?: { dir: string; code: ProjectDirRefusalCode; bound_to?: string; links_to?: string; copied_from?: string; fix?: string };
}

/** Run `resolve` and assert that it answers `outcome`: an answer, or the refusal error it names. */
export function expectResolution(resolve: () => ConfigDir, outcome: Outcome): void {
	if (outcome.throws === undefined) return expectOutcome(resolve(), outcome);
	const { dir, code, bound_to, links_to, copied_from, fix } = outcome.throws;
	let thrown: unknown;
	try {
		resolve();
	} catch (error) {
		thrown = error;
	}
	expect(thrown).toBeInstanceOf(ProjectDirRefusedError);
	const { refused, message } = thrown as ProjectDirRefusedError;
	expect([refused.dir, refused.code]).toEqual([at(dir), code]);
	expect(refused.reason).toBe(
		code === "pin_mismatch"
			? refusalText(code, { boundTo: bound_to as string, linksTo: links_to as string })
			: refusalText(code as Exclude<ProjectDirRefusalCode, "pin_mismatch">),
	);
	if (fix !== undefined) expect(message.slice(-(fix.length + 2))).toBe(`. ${fix}`);
	expect(refused.bound_to).toBe(bound_to);
	expect(refused.copied_from).toBe(copied_from === undefined ? undefined : at(copied_from));
}

/**
 * Run `ops` once, at the first `lstat` of `candidate` (`before_look`: as the walk's one look at it
 * begins) or of an `identity.json` (`after_look`: the first file read after that look). The swap
 * is real filesystem work; the spy only says when.
 */
export function injectAt(when: "before_look" | "after_look", candidate: string, ops: Op[]): void {
	const real = fs.lstatSync;
	let armed = true;
	const hit = (path: unknown) =>
		when === "before_look" ? path === candidate : typeof path === "string" && path.endsWith(`/${IDENTITY_FILE}`);
	vi.spyOn(fs, "lstatSync").mockImplementation(((path: fs.PathLike, options?: object) => {
		if (armed && hit(path)) {
			armed = false;
			for (const op of ops) apply(op);
		}
		return real(path, options as never);
	}) as typeof fs.lstatSync);
}

/** Make everything under the throwaway $HOME readable again, so it can be removed. */
function unlockHome(): void {
	execFileSync("chmod", ["-R", "u+rwx", join(home, "..")]);
}

/** Assert that `resolved` answers `outcome`: where its files are, and how it is shown. */
export function expectOutcome(resolved: ConfigDir, outcome: Outcome): void {
	expect(resolved.source).toBe(outcome.source as string);
	if (outcome.dir !== undefined) {
		expect(resolved.shown).toBe(at(outcome.dir));
	}
	if (outcome.real_dir !== undefined) {
		expect(resolved.path).toBe(at(outcome.real_dir));
	}
	expect(resolved.refused ?? []).toEqual(
		(outcome.refused ?? []).map((r) => ({
			dir: at(r.dir),
			code: r.code,
			reason: sentenceOf(r.code),
			...(r.copied_from !== undefined && { copied_from: at(r.copied_from) }),
			...(r.also_bound_at !== undefined && { also_bound_at: at(r.also_bound_at) }),
		})),
	);
}

export function apply(op: Op): void {
	const path = at(op.at ?? "");
	switch (op.op) {
		case "dir":
			fs.mkdirSync(path, { recursive: true, mode: 0o700 });
			fs.writeFileSync(join(path, "profiles.json"), "{}", PRIVATE);
			return writeIdentity(path, op);
		case "link":
			fs.mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
			return fs.symlinkSync(op.to as string, path);
		case "unlink":
			return fs.unlinkSync(path);
		case "move":
			return fs.renameSync(path, at(op.to as string));
		case "remove":
			return fs.rmSync(path, { recursive: true, force: true });
		case "mkdir":
			return void fs.mkdirSync(path, { recursive: true, mode: 0o700 });
		case "chmod":
			return fs.chmodSync(path, Number.parseInt(op.mode as string, 8));
		case "file":
			return fs.writeFileSync(path, "", PRIVATE);
		case "bind":
			return recordBoundDir(path);
		case "registry-raw":
			return writeRegistry(op.nested === undefined ? (op.bytes as string) : "[".repeat(op.nested));
		case "registry-entry":
			return setEntry(path, op.entry as Record<string, string>);
		default:
			throw new Error(`unknown op ${op.op}`);
	}
}
