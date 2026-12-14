// A delegated key's signing seed: `delegates/<id>.json`, 0600, read only by `auth-resolve.ts`.
import * as fs from "node:fs";
import { join } from "node:path";
import { ensureDir, writeAtomic } from "./config.js";
import { fromBase64Url, toBase64Url, validatePathId } from "./crypto/keys.js";

const SEED_SIZE = 32;

function delegateFile(configDir: string, delegateId: string): string {
	validatePathId(delegateId, "delegate ID");
	return join(configDir, "delegates", `${delegateId}.json`);
}

export function saveDelegateSeed(
	configDir: string,
	delegateId: string,
	seed: Uint8Array,
): void {
	const file = delegateFile(configDir, delegateId);
	ensureDir(join(configDir, "delegates"));
	writeAtomic(
		file,
		`${JSON.stringify({ delegate_id: delegateId, signing_key: toBase64Url(seed) })}\n`,
	);
}

/** The seed held in `configDir` for this delegate, or undefined when its file is absent. */
export function loadDelegateSeed(
	configDir: string,
	delegateId: string,
): Uint8Array | undefined {
	const file = delegateFile(configDir, delegateId);
	if (!fs.existsSync(file)) return undefined;
	const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as {
		delegate_id?: unknown;
		signing_key?: unknown;
	};
	if (parsed.delegate_id !== delegateId) {
		throw new Error("Corrupt delegate key file");
	}
	return decodeSeed(parsed.signing_key);
}

export function removeDelegateSeed(configDir: string, delegateId: string): void {
	fs.rmSync(delegateFile(configDir, delegateId), { force: true });
}

function decodeSeed(value: unknown): Uint8Array {
	if (typeof value !== "string") throw new Error("Corrupt delegate key file");
	const seed = fromBase64Url(value);
	if (seed.length !== SEED_SIZE) throw new Error("Corrupt delegate key file");
	return seed;
}

/** What a delegated key and its profile may be called: also a file name, so no separators. */
export const DELEGATE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

function pendingFile(configDir: string, name: string): string {
	if (!DELEGATE_NAME_RE.test(name)) {
		throw new Error(
			"--name must be lowercase letters, digits and dashes, at most 32 characters.",
		);
	}
	return join(configDir, "delegates", "pending", `${name}.json`);
}

/** Holds a seed born here until the owner has registered its public key and the id is known. */
export function savePendingDelegateSeed(
	configDir: string,
	name: string,
	seed: Uint8Array,
): void {
	const file = pendingFile(configDir, name);
	ensureDir(join(configDir, "delegates", "pending"));
	writeAtomic(file, `${JSON.stringify({ signing_key: toBase64Url(seed) })}\n`);
}

/** The pending seed for `name`, or undefined when none was generated. */
export function loadPendingDelegateSeed(
	configDir: string,
	name: string,
): Uint8Array | undefined {
	const file = pendingFile(configDir, name);
	if (!fs.existsSync(file)) return undefined;
	const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as {
		signing_key?: unknown;
	};
	return decodeSeed(parsed.signing_key);
}

export function removePendingDelegateSeed(
	configDir: string,
	name: string,
): void {
	fs.rmSync(pendingFile(configDir, name), { force: true });
}
