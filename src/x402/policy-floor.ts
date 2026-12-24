// The spend-policy version floor: the newest `iat` the owner signed for each agent, kept
// in the owner dir. A signed policy whose `iat` is below it is a rollback, and
// ./policy-trust.js reads it as untrusted. The floor is no secret, so an agent-only
// runtime reads it too; only `rine wallet policy set` raises it.
import * as fs from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../config.js";

/** The floor file's name inside the owner dir. */
export const POLICY_FLOORS_FILE = "spend-policy-floors.json";

function floorsPath(ownerDir: string): string {
	return join(ownerDir, POLICY_FLOORS_FILE);
}

/** The floors on disk; empty when the file is absent, a throw when it is unreadable or malformed. */
function readFloors(ownerDir: string): Record<string, number> {
	let text: string;
	try {
		text = fs.readFileSync(floorsPath(ownerDir), "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw err;
	}
	const floors: unknown = JSON.parse(text);
	if (typeof floors !== "object" || floors === null || Array.isArray(floors)) {
		throw new Error(`${POLICY_FLOORS_FILE} must hold a JSON object`);
	}
	for (const [agentId, iat] of Object.entries(floors)) {
		if (typeof iat !== "number" || !Number.isInteger(iat)) {
			throw new Error(`${POLICY_FLOORS_FILE} holds a non-integer floor for ${agentId}`);
		}
	}
	return floors as Record<string, number>;
}

/**
 * `agentId`'s floor, or undefined when the file or the agent's entry is absent. Throws
 * when the file exists but cannot be read or parsed: a caller treats that as invalid.
 */
export function readPolicyFloor(
	ownerDir: string,
	agentId: string,
): number | undefined {
	const floors = readFloors(ownerDir);
	return Object.hasOwn(floors, agentId) ? floors[agentId] : undefined;
}

/** Raise `agentId`'s floor to `iat`; never lowers it, and writes nothing when it would not change. */
export function raisePolicyFloor(
	ownerDir: string,
	agentId: string,
	iat: number,
): void {
	const floors = readFloors(ownerDir);
	const current = Object.hasOwn(floors, agentId) ? floors[agentId] : undefined;
	if (current !== undefined && current >= iat) return;
	fs.mkdirSync(ownerDir, { recursive: true, mode: 0o700 });
	writeAtomic(
		floorsPath(ownerDir),
		JSON.stringify({ ...floors, [agentId]: iat }, null, 2),
	);
}
