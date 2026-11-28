import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	ConsentEnvError,
	SpendPolicyMode,
	agentOnlyFromEnv,
	oversightFromEnv,
	spendPolicyModeFromEnv,
	switchFromEnv,
} from "../src/consent-env.js";

interface SwitchVectors {
	switches: { variable: string }[];
	cases: { value: string | null; result: "on" | "off" | "error" }[];
}
const VECTORS = JSON.parse(
	readFileSync(
		new URL("./fixtures/consent-switch-vectors.json", import.meta.url),
		"utf-8",
	),
) as SwitchVectors;

describe("consent switches", () => {
	it("parses every shared vector the way the Python twin does", () => {
		const readers = {
			RINE_AGENT_ONLY: agentOnlyFromEnv,
			RINE_ENFORCE_OVERSIGHT: oversightFromEnv,
		};
		for (const { variable } of VECTORS.switches) {
			const read = readers[variable as keyof typeof readers];
			for (const { value, result } of VECTORS.cases) {
				const env = value === null ? {} : { [variable]: value };
				if (result === "error") {
					expect(() => read(env), `${variable}=${value}`).toThrow(ConsentEnvError);
				} else {
					expect(read(env), `${variable}=${value}`).toBe(result === "on");
				}
			}
		}
	});

	for (const [name, read, variable] of [
		["agent-only", agentOnlyFromEnv, "RINE_AGENT_ONLY"],
		["oversight", oversightFromEnv, "RINE_ENFORCE_OVERSIGHT"],
	] as const) {
		describe(name, () => {
			it("is off when unset, empty, 0 or false", () => {
				for (const value of [undefined, "", "0", "false"]) {
					expect(read({ [variable]: value })).toBe(false);
				}
			});
			it("is on for 1 and true", () => {
				expect(read({ [variable]: "1" })).toBe(true);
				expect(read({ [variable]: "true" })).toBe(true);
			});
			it("fails closed on any other value, naming the accepted ones", () => {
				for (const value of ["yes", "TRUE", "on", "signed"]) {
					expect(() => read({ [variable]: value })).toThrow(ConsentEnvError);
				}
				expect(() => read({ [variable]: "yes" })).toThrow(/1, true, 0, false/);
			});
		});
	}

	describe("spend policy", () => {
		it("accepts any policy when unset, empty, 0 or false", () => {
			for (const value of [undefined, "", "0", "false"]) {
				expect(spendPolicyModeFromEnv({ RINE_SPEND_POLICY: value })).toBe(
					SpendPolicyMode.Any,
				);
			}
		});
		it("accepts only a signed policy for `signed`", () => {
			expect(spendPolicyModeFromEnv({ RINE_SPEND_POLICY: "signed" })).toBe(
				SpendPolicyMode.SignedOnly,
			);
		});
		it("fails closed on any other value", () => {
			for (const value of ["1", "true", "sign", "Signed"]) {
				expect(() =>
					spendPolicyModeFromEnv({ RINE_SPEND_POLICY: value }),
				).toThrow(/signed, 0, false/);
			}
		});
	});

	it("reads process.env by default", () => {
		const before = process.env.RINE_AGENT_ONLY;
		process.env.RINE_AGENT_ONLY = "1";
		try {
			expect(agentOnlyFromEnv()).toBe(true);
		} finally {
			if (before === undefined) delete process.env.RINE_AGENT_ONLY;
			else process.env.RINE_AGENT_ONLY = before;
		}
	});
});

describe("switchFromEnv", () => {
	it("test_switch_from_env_when_an_integrator_names_its_own_variable_then_it_follows_the_shared_rules", () => {
		expect(switchFromEnv("MY_SWITCH", { MY_SWITCH: "true" })).toBe(true);
		expect(switchFromEnv("MY_SWITCH", { MY_SWITCH: "0" })).toBe(false);
		expect(switchFromEnv("MY_SWITCH", {})).toBe(false);
		expect(() => switchFromEnv("MY_SWITCH", { MY_SWITCH: "yes" })).toThrow(
			ConsentEnvError,
		);
	});
});
