// The operation catalog: every action a surface offers (MCP tool, CLI command, SDK admin method),
// with the tier it signs as and the risk it carries. Every surface derives its lists from here.
import { ADMIN_OPERATIONS } from "./catalog-admin.js";
import { AGENT_OPERATIONS } from "./catalog-agent.js";
import { FILES_OPERATIONS } from "./catalog-files.js";
import { GROUP_OPERATIONS } from "./catalog-groups.js";
import { HOOK_OPERATIONS } from "./catalog-hooks.js";
import { LOCAL_OPERATIONS } from "./catalog-local.js";
import { MESSAGING_OPERATIONS } from "./catalog-messaging.js";
import { ORG_OPERATIONS } from "./catalog-org.js";
import { PAYMENT_OPERATIONS } from "./catalog-payments.js";
import { SPACE_OPERATIONS } from "./catalog-spaces.js";
import { tierOfRoutes } from "../route-tier.js";
import { OperationId } from "./ids.js";
import type { Operation, OperationDef } from "./types.js";

export { OperationId } from "./ids.js";
export { McpGapReason, OpTier, Risk } from "./types.js";
export type { McpGap, Operation, SdkAdminNames } from "./types.js";

const DEFINITIONS: Readonly<Record<OperationId, OperationDef>> = {
	...MESSAGING_OPERATIONS,
	...FILES_OPERATIONS,
	...SPACE_OPERATIONS,
	...HOOK_OPERATIONS,
	...GROUP_OPERATIONS,
	...AGENT_OPERATIONS,
	...LOCAL_OPERATIONS,
	...PAYMENT_OPERATIONS,
	...ADMIN_OPERATIONS,
	...ORG_OPERATIONS,
};

function resolve(definition: OperationDef): Operation {
	const tier = definition.routes === undefined ? definition.tier : tierOfRoutes(definition.routes);
	return { ...definition, tier };
}

export const OPERATIONS = Object.fromEntries(
	(Object.keys(DEFINITIONS) as OperationId[]).map((id) => [id, resolve(DEFINITIONS[id])]),
) as Readonly<Record<OperationId, Operation>>;

/** An operation together with its id. */
export interface OperationEntry extends Operation {
	id: OperationId;
}

const ENTRIES: readonly OperationEntry[] = (
	Object.keys(OperationId) as OperationId[]
)
	.sort()
	.map((id) => ({ id, ...OPERATIONS[id] }));

function indexBy(
	surface: string,
	names: (entry: OperationEntry) => readonly string[],
): ReadonlyMap<string, OperationEntry> {
	const index = new Map<string, OperationEntry>();
	for (const entry of ENTRIES) {
		for (const name of names(entry)) {
			const taken = index.get(name);
			if (taken !== undefined) {
				throw new Error(
					`operation catalog: ${surface} "${name}" belongs to both ${taken.id} and ${entry.id}`,
				);
			}
			index.set(name, entry);
		}
	}
	return index;
}

const BY_MCP = indexBy("MCP tool", (entry) =>
	entry.mcp === undefined ? [] : [entry.mcp],
);
const BY_CLI = indexBy("CLI command", (entry) => [
	...(entry.cli === undefined ? [] : [entry.cli]),
	...(entry.cliAliases ?? []),
]);

/** Every operation, ordered by id. */
export function listOperations(): readonly OperationEntry[] {
	return ENTRIES;
}

/** The operation an MCP tool runs, or `undefined` for a name the catalog does not know. */
export function operationByMcp(tool: string): OperationEntry | undefined {
	return BY_MCP.get(tool);
}

/** The operation a CLI command runs; `path` is the space-joined command path (`"group create"`). */
export function operationByCli(path: string): OperationEntry | undefined {
	return BY_CLI.get(path);
}
