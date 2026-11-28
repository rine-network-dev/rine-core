// `<configDir>/identity.json`: the write side. The record and its reader live in
// `identity-record.ts`, which the config-dir walk imports without a cycle.
import { join } from "node:path";
import { writeAtomic } from "./config.js";
import { IDENTITY_FILE, type IdentityFile } from "./identity-record.js";

/** Write the dir's `identity.json` atomically (0600). */
export function writeIdentityFile(configDir: string, identity: IdentityFile): void {
	writeAtomic(join(configDir, IDENTITY_FILE), `${JSON.stringify(identity, null, 2)}\n`);
}
