import { describe, expect, it } from "vitest";
import { OversightState, actingAgentOversight } from "../src/oversight.js";

const watched = { id: "a1", human_oversight: true };
const free = { id: "a2", human_oversight: false };

describe("actingAgentOversight", () => {
	it("test_oversight_with_an_agent_id_when_own_agent_listed_then_its_own_flag_decides", () => {
		expect(actingAgentOversight([free, watched], "a1")).toBe(OversightState.Required);
		expect(actingAgentOversight([watched, free], "a2")).toBe(OversightState.NotRequired);
	});

	it("test_oversight_when_agent_id_matches_nobody_then_unreadable_not_the_first_agent", () => {
		expect(actingAgentOversight([free, watched], "gone")).toBe(OversightState.Unreadable);
	});

	it("test_oversight_without_an_agent_id_when_one_agent_listed_then_that_agent_decides", () => {
		expect(actingAgentOversight([watched], null)).toBe(OversightState.Required);
		expect(actingAgentOversight([free], undefined)).toBe(OversightState.NotRequired);
	});

	it("test_oversight_without_an_agent_id_when_several_or_no_agents_then_unreadable", () => {
		expect(actingAgentOversight([free, watched], null)).toBe(OversightState.Unreadable);
		expect(actingAgentOversight([], null)).toBe(OversightState.Unreadable);
	});
});
