/**
 * The `peer_not_admitted` refusal is thrown deep in core with no surface
 * context, so it names the reclaim verb in both spellings: the CLI's and the
 * agent surfaces'. Naming only the CLI left an MCP or OpenClaw agent with a
 * remedy it cannot run.
 */
import { describe, expect, it } from "vitest";
import { peerNotAdmittedRefusal } from "../src/mls-peer-refusal.js";

const GROUP_ID = "0f1e2d3c-4b5a-4968-8776-655443322110";

describe("peerNotAdmittedRefusal", () => {
	it("test_peer_not_admitted_refusal_when_rendered_names_cli_and_tool_verbs", () => {
		const refusal = peerNotAdmittedRefusal(GROUP_ID);
		expect(refusal.reason).toBe("peer_not_admitted");
		expect(refusal.message).toContain(
			"`rine group resume-admission --reclaim` on the CLI",
		);
		expect(refusal.message).toContain(
			"`rine_group_reclaim` on an agent surface",
		);
		expect(refusal.message).toContain("(an admin is not required)");
	});
});
