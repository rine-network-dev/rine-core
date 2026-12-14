// Loads the hand-authored vectors in tests/vectors/files-local/ and builds their fixtures.
// The Python twin is rine-sdk/tests/local_files_support.py; both read the same JSON.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VECTORS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tests", "vectors");

/** A vector string: plain, repeated, or a concatenation of such. */
export type Templated = string | { repeat: string; times: number } | { concat: Templated[] };

export interface FixtureEntry {
	path: string;
	type: "file" | "dir" | "symlink" | "hardlink" | "fifo";
	content?: string;
	target?: string;
}

/** One vector file; `suite` is its directory under tests/vectors (the local-file vectors by default). */
export function loadVector<T>(name: string, suite = "files-local"): T {
	return JSON.parse(fs.readFileSync(join(VECTORS_ROOT, suite, name), "utf8")) as T;
}

export function expand(value: Templated): string {
	if (typeof value === "string") return value;
	if ("repeat" in value) return value.repeat.repeat(value.times);
	return value.concat.map(expand).join("");
}

/** A fresh scratch dir, its real path (so `{tmp}` matches what the resolver reports). */
export function scratchDir(): string {
	return fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "rine-files-local-")));
}

export function fill(value: Templated, tmp: string): string {
	return expand(value).replaceAll("{tmp}", tmp);
}

export function build(tmp: string, entries: readonly FixtureEntry[]): void {
	for (const entry of entries) place(tmp, entry);
}

export function place(tmp: string, entry: FixtureEntry): void {
	const path = join(tmp, entry.path);
	fs.mkdirSync(dirname(path), { recursive: true });
	if (entry.type === "dir") fs.mkdirSync(path, { recursive: true });
	else if (entry.type === "file") fs.writeFileSync(path, entry.content ?? "");
	else if (entry.type === "symlink") fs.symlinkSync(fill(entry.target ?? "", tmp), path);
	else if (entry.type === "hardlink") fs.linkSync(join(tmp, entry.target ?? ""), path);
	else execFileSync("mkfifo", [path]);
}

export function remove(tmp: string): void {
	fs.rmSync(tmp, { recursive: true, force: true });
}
