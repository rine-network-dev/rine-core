// rine Funnel local HMAC-secret store. The secret is generated
// CLIENT-SIDE (randomBytes(32) hex) and NEVER sent to rine; it lives under the
// resolved config dir as a sibling of the identity-key layout, with the same
// restrictive perms (file 0600, dir 0700) and the same atomic write.
//
//   {configDir}/funnel/{agentId}/{name}.secret   # raw 64-hex secret, mode 0600
//
// Every path goes through `funnelSecretDir` and `hookSecretPath`, which canonicalise
// the agent id and refuse a name the server would not accept: no path escapes the dir.

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { basename, join } from "node:path";
import { writeAtomic } from "../config.js";
import { isErrno } from "../errno.js";
import { UUID_RE_ANY_CASE } from "../uuid.js";
import { HookSecretStoreError } from "./hook-errors.js";

/**
 * DNS-label-safe hook name (mirrors the backend HOOK_NAME_PATTERN): lowercase,
 * <=32 chars, no leading/trailing hyphen, and NO consecutive hyphens so the
 * shared-edge `--` separator stays unambiguous.
 */
const HOOK_NAME_RE = /^[a-z0-9](-?[a-z0-9]){0,31}$/;

/**
 * Minimum hook-name length. The name becomes the leading DNS label of the
 * funnel hostname, and the relay appends a `--` separator to build the cert
 * subject. A name shorter than 3 chars pushes that `--` into label positions
 * 3–4 — the R-LDH reserved slot (the `xn--` ACE-prefix form) — which Let's
 * Encrypt refuses to certify, so the relay never gets a cert.
 */
export const HOOK_NAME_MIN_LENGTH = 3;

/** The refusal sentence for an agent id that is not a UUID. */
export const AGENT_ID_SENTENCE = "agent id must be an agent UUID";

/**
 * The server's naming rule and nothing more: a reason the name breaks it, or
 * `null`. Everything that only reads, deletes or locates a hook uses this, so a
 * legacy hook the server still accepts (a 2-character name) stays reachable.
 */
export function hookNamePatternError(name: string): string | null {
	if (!HOOK_NAME_RE.test(name)) {
		return "hook name must use lowercase letters, digits and single hyphens (no leading, trailing, or consecutive hyphens; max 32)";
	}
	return null;
}

/**
 * Return a human-readable reason a NEW hook name is un-certifiable, or `null`
 * when it is valid: the {@link HOOK_NAME_MIN_LENGTH} floor on top of the
 * server's pattern. Callers surface the exact rule violated at create time
 * instead of failing cold at cert issuance.
 */
export function hookNameError(name: string): string | null {
	if (name.length < HOOK_NAME_MIN_LENGTH) {
		return `hook name must be at least ${HOOK_NAME_MIN_LENGTH} characters (DNS label rule)`;
	}
	return hookNamePatternError(name);
}

export function isValidHookName(name: string): boolean {
	return hookNameError(name) === null;
}

/** An agent UUID in the lowercase form the server issues, or a `TypeError`. */
export function funnelAgentId(agentId: string): string {
	if (!UUID_RE_ANY_CASE.test(agentId)) throw new TypeError(AGENT_ID_SENTENCE);
	return agentId.toLowerCase();
}

/** Generate a 32-byte HMAC secret as 64 hex chars (client-side only). */
export function generateHookSecret(): string {
	return randomBytes(32).toString("hex");
}

/** Directory holding one agent's funnel secrets. */
export function funnelSecretDir(configDir: string, agentId: string): string {
	return join(configDir, "funnel", funnelAgentId(agentId));
}

/** Absolute path of a hook's secret file. */
export function hookSecretPath(
	configDir: string,
	agentId: string,
	name: string,
): string {
	const problem = hookNamePatternError(name);
	if (problem !== null) throw new TypeError(problem);
	return join(funnelSecretDir(configDir, agentId), `${name}.secret`);
}

/**
 * Persist a hook secret atomically with file mode 0600 in a 0700 dir (an
 * existing `funnel/` or agent dir is tightened too). Returns the path it wrote so
 * callers can tell the operator where the secret lives. A symlinked `funnel/` is
 * followed: the user-owned config dir is the trust boundary.
 */
export function saveHookSecret(
	configDir: string,
	agentId: string,
	name: string,
	secret: string | Uint8Array,
): string {
	const path = hookSecretPath(configDir, agentId, name);
	const dir = funnelSecretDir(configDir, agentId);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	fs.chmodSync(join(configDir, "funnel"), 0o700);
	fs.chmodSync(dir, 0o700);
	writeAtomic(path, secret, { durableEntry: true });
	return path;
}

/** The bytes of a regular file, opened without blocking so a FIFO cannot hang the read. */
function readRegularFile(path: string): Uint8Array {
	const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
	try {
		if (!fs.fstatSync(fd).isFile()) throw new Error("not a regular file");
		return fs.readFileSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}

/** Read a hook secret, or undefined if it is not stored (or cannot be read). */
export function loadHookSecret(
	configDir: string,
	agentId: string,
	name: string,
): string | undefined {
	const path = hookSecretPath(configDir, agentId, name);
	try {
		return Buffer.from(readRegularFile(path)).toString("utf-8").trim();
	} catch {
		return undefined;
	}
}

/**
 * The exact bytes of the stored secret, or `undefined` when none is stored. Only
 * a missing file means "none": an unreadable file, a non-regular file or bytes
 * that are not UTF-8 throw {@link HookSecretStoreError}, so a create never
 * overwrites something it could not put back.
 */
export function snapshotHookSecret(
	configDir: string,
	agentId: string,
	name: string,
): Uint8Array | undefined {
	const path = hookSecretPath(configDir, agentId, name);
	try {
		const bytes = readRegularFile(path);
		new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return bytes;
	} catch (error) {
		if (isErrno(error, "ENOENT")) return undefined;
		const reason =
			error instanceof TypeError
				? "it is not valid UTF-8"
				: error instanceof Error
					? error.message
					: String(error);
		throw HookSecretStoreError.unreadable(path, reason);
	}
}

/** Remove the temp files a crashed atomic write of this hook's secret left behind. */
export function sweepHookSecretTemps(
	configDir: string,
	agentId: string,
	name: string,
): void {
	const dir = funnelSecretDir(configDir, agentId);
	const prefix = `${basename(hookSecretPath(configDir, agentId, name))}.`;
	let entries: string[];
	try {
		entries = fs.readdirSync(dir);
	} catch (error) {
		if (isErrno(error, "ENOENT")) return;
		throw error;
	}
	for (const entry of entries) {
		if (
			entry.startsWith(prefix) &&
			/^[0-9a-f]{16}\.tmp$/.test(entry.slice(prefix.length))
		)
			fs.rmSync(join(dir, entry), { force: true });
	}
}

/** Remove a hook secret (no error if it is already absent). */
export function deleteHookSecret(
	configDir: string,
	agentId: string,
	name: string,
): void {
	fs.rmSync(hookSecretPath(configDir, agentId, name), { force: true });
}
