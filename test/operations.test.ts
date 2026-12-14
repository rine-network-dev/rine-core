import { describe, expect, it } from "vitest";
import {
	OPERATIONS,
	OperationId,
	OpTier,
	Risk,
	listOperations,
	operationByCli,
	operationByMcp,
} from "../src/index.js";
import { ADMIN_OPERATIONS } from "../src/operations/catalog-admin.js";
import { AGENT_OPERATIONS } from "../src/operations/catalog-agent.js";
import { GROUP_OPERATIONS } from "../src/operations/catalog-groups.js";
import { HOOK_OPERATIONS } from "../src/operations/catalog-hooks.js";
import { MESSAGING_OPERATIONS } from "../src/operations/catalog-messaging.js";
import { ORG_OPERATIONS } from "../src/operations/catalog-org.js";
import { PAYMENT_OPERATIONS } from "../src/operations/catalog-payments.js";

const entries = listOperations();

describe("operation catalog", () => {
	it("holds an operation for every id, and no more", () => {
		expect(Object.keys(OPERATIONS).sort()).toEqual(
			Object.keys(OperationId).sort(),
		);
	});

	it("names each MCP tool and each CLI command path once", () => {
		const names = entries.flatMap((op) => [
			...(op.mcp === undefined ? [] : [`mcp ${op.mcp}`]),
			...(op.cli === undefined ? [] : [`cli ${op.cli}`]),
			...(op.cliAliases ?? []).map((alias) => `cli ${alias}`),
		]);
		expect(new Set(names).size).toBe(names.length);
	});

	describe("rule 1: an op that calls routes takes its tier from the route table", () => {
		const routed = (group: object) =>
			Object.keys(group)
				.map((id) => OPERATIONS[id as OperationId])
				.filter((op) => op.routes !== undefined);

		it("declares routes for every op that is not Agent-tier and not a local root op", () => {
			const missing = entries
				.filter((op) => op.tier !== OpTier.Agent && op.routes === undefined)
				.map((op) => op.id);
			expect(missing.sort()).toEqual(
				[
					"AuthToken",
					"FleetConnect",
					"IdentityNew",
					"KeysExport",
					"KeysImport",
					"OrgDelegateAdopt",
					"OrgDelegateKeygen",
					"OrgPhrase",
					"OrgRecover",
					"Onboard",
					"Register",
					"WalletPolicySet",
				].sort(),
			);
		});

		// A misspelled admin route is no admin route, so it would resolve to Agent: pin
		// the groups that hold only admin operations, and the ones that hold none.
		it("resolves every routed op of the admin and org groups to Admin or Reader", () => {
			for (const op of [...routed(ADMIN_OPERATIONS), ...routed(ORG_OPERATIONS)]) {
				expect([OpTier.Admin, OpTier.Reader]).toContain(op.tier);
			}
		});

		it("resolves every routed op of the agent-facing groups to Agent", () => {
			for (const group of [
				AGENT_OPERATIONS,
				GROUP_OPERATIONS,
				HOOK_OPERATIONS,
				MESSAGING_OPERATIONS,
				PAYMENT_OPERATIONS,
			]) {
				for (const op of routed(group)) expect(op.tier).toBe(OpTier.Agent);
			}
		});

		it("resolves a route that only reads reader routes to Reader", () => {
			expect(operationByCli("org rules show")?.tier).toBe(OpTier.Reader);
			expect(operationByCli("org rules set")?.tier).toBe(OpTier.Admin);
		});
	});

	describe("rule 2: ops that read or write root material are Admin", () => {
		for (const cli of [
			"register",
			"onboard",
			"org recover",
			"org phrase",
			"org branch create",
			"identity new",
			"keys export",
			"auth token",
			"wallet policy set",
		]) {
			it(`${cli} is Admin`, () => {
				expect(operationByCli(cli)?.tier).toBe(OpTier.Admin);
			});
		}
	});

	describe("rule 2b: an agent rotates its own keys", () => {
		it("keys rotate is Agent tier, so an agent-only runtime may run it", () => {
			expect(operationByCli("keys rotate")?.tier).toBe(OpTier.Agent);
		});
	});

	describe("rule 3: risk", () => {
		const risk = (cli: string) => operationByCli(cli)?.risk;
		it("marks outward ops", () => {
			for (const cli of [
				"group create",
				"group join",
				"webhook create",
				"hook create",
			]) {
				expect(risk(cli), cli).toBe(Risk.Outward);
			}
		});
		it("marks irreversible ops", () => {
			for (const cli of [
				"group delete",
				"group kick",
				"group vote",
				"agent revoke",
				"org branch revoke",
			]) {
				expect(risk(cli), cli).toBe(Risk.Irreversible);
			}
			expect(operationByMcp("rine_group_reclaim")?.risk).toBe(
				Risk.Irreversible,
			);
			expect(OPERATIONS[OperationId.OrgErase].risk).toBe(Risk.Irreversible);
		});
		it("marks money ops", () => {
			expect(risk("pay")).toBe(Risk.Money);
			expect(risk("fulfill")).toBe(Risk.Money);
			expect(risk("wallet policy set")).toBe(Risk.Money);
		});
		it("marks plain messaging and own card or exposure as self-write", () => {
			for (const cli of [
				"send",
				"reply",
				"agent describe",
				"agent exposure set",
			]) {
				expect(risk(cli), cli).toBe(Risk.SelfWrite);
			}
			expect(OPERATIONS[OperationId.MessageSendAndWait].risk).toBe(
				Risk.SelfWrite,
			);
		});
		it("marks reads", () => {
			for (const cli of ["inbox", "read", "thread", "whoami", "group list"]) {
				expect(risk(cli), cli).toBe(Risk.Read);
			}
		});
	});

	describe("every agent-tier op has an MCP tool or a recorded reason", () => {
		it("test_agent_operation_when_listed_has_exactly_one_of_mcp_or_mcp_gap", () => {
			const wrong = entries
				.filter((op) => op.tier === OpTier.Agent)
				.filter((op) => (op.mcp === undefined) === (op.mcpGap === undefined))
				.map((op) => op.id);
			expect(wrong).toEqual([]);
		});
		it("test_non_agent_operation_when_listed_has_no_mcp_gap", () => {
			const wrong = entries
				.filter((op) => op.tier !== OpTier.Agent && op.mcpGap !== undefined)
				.map((op) => op.id);
			expect(wrong).toEqual([]);
		});
		// Pins the ruled tally: changing a count means changing the ruling with it.
		it("test_mcp_gap_tally_when_counted_is_13_covered_and_32_cli_only", () => {
			const gaps = entries.flatMap((op) => (op.mcpGap ? [op.mcpGap] : []));
			expect(gaps.filter((gap) => "coveredBy" in gap)).toHaveLength(13);
			expect(gaps.filter((gap) => "cliOnly" in gap)).toHaveLength(32);
		});
	});

	describe("lookups", () => {
		it("finds an op by MCP tool, by CLI path and by CLI alias", () => {
			expect(operationByMcp("rine_send")?.id).toBe(OperationId.MessageSend);
			expect(operationByCli("send")?.id).toBe(OperationId.MessageSend);
			expect(operationByCli("message send")?.id).toBe(OperationId.MessageSend);
		});
		it("answers undefined for names the catalog does not know", () => {
			expect(operationByMcp("rine_nope")).toBeUndefined();
			expect(operationByCli("nope")).toBeUndefined();
		});
		it("lists operations ordered by id", () => {
			const ids = entries.map((op) => op.id);
			expect(ids).toEqual([...ids].sort());
		});
	});
});
