import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeTiers } from "../src/auth-describe.js";
import { agentTierProfile } from "../src/auth-resolve.js";
import { deriveOrg } from "../src/crypto/index.js";
import { saveRoot } from "../src/owner.js";
import { saveProfiles } from "../src/profiles.js";
import { FIXTURE_ROOT } from "../src/testing.js";

const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ROOT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const ORG = deriveOrg(FIXTURE_ROOT).orgId;
const OTHER_ORG = deriveOrg(OTHER_ROOT).orgId;
const AGENT_PRINCIPAL = `agent:${AGENT_ID}`;

let tmp: string;
let configDir: string;
let ownerDir: string;

const agentEntry = (orgId: string) => ({
	org_id: orgId,
	principal: AGENT_PRINCIPAL,
	agent_id: AGENT_ID,
});

beforeEach(() => {
	tmp = fs.mkdtempSync(join(tmpdir(), "rine-describe-tiers-"));
	configDir = join(tmp, "config");
	ownerDir = join(tmp, "owner");
	fs.mkdirSync(configDir, { recursive: true });
	fs.mkdirSync(ownerDir, { recursive: true });
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("describeTiers", () => {
	it("test_describe_tiers_when_the_owner_holds_the_same_orgs_root_then_agent_and_org_are_named", () => {
		saveRoot(ownerDir, FIXTURE_ROOT);
		saveProfiles(ownerDir, { default: { org_id: ORG, principal: `org:${ORG}` } });
		saveProfiles(configDir, { default: agentEntry(ORG) });

		expect(describeTiers({ configDir, ownerDir })).toEqual({
			agent: AGENT_PRINCIPAL,
			admin: `org:${ORG}`,
		});
	});

	it("test_describe_tiers_when_the_owners_org_is_another_orgs_then_the_admin_tier_is_none", () => {
		saveRoot(ownerDir, OTHER_ROOT);
		saveProfiles(ownerDir, {
			default: { org_id: OTHER_ORG, principal: `org:${OTHER_ORG}` },
		});
		saveProfiles(configDir, { default: agentEntry(ORG) });

		expect(describeTiers({ configDir, ownerDir })).toEqual({
			agent: AGENT_PRINCIPAL,
			admin: null,
		});
	});

	it("test_describe_tiers_when_the_owner_dir_has_no_root_then_its_profile_is_not_an_admin_tier", () => {
		saveProfiles(ownerDir, { default: { org_id: ORG, principal: `org:${ORG}` } });

		expect(describeTiers({ configDir, ownerDir })).toEqual({
			agent: null,
			admin: null,
		});
	});

	it("test_describe_tiers_when_agent_only_then_the_admin_tier_is_none_whatever_the_dir_holds", () => {
		saveProfiles(configDir, {
			default: agentEntry(ORG),
			ops: { org_id: ORG, principal: `org:${ORG}` },
		});

		expect(describeTiers({ configDir, agentOnly: true }, "ops")).toEqual({
			agent: AGENT_PRINCIPAL,
			admin: null,
		});
	});
});

describe("agentTierProfile", () => {
	it("test_agent_tier_profile_when_the_named_profile_is_not_an_agent_then_default_answers", () => {
		saveProfiles(configDir, {
			default: agentEntry(ORG),
			ops: { org_id: ORG, principal: `org:${ORG}` },
		});

		expect(agentTierProfile(configDir, "ops")).toBe("default");
		expect(agentTierProfile(configDir, undefined)).toBe("default");
	});

	it("test_agent_tier_profile_when_the_named_profile_is_an_agent_then_it_wins", () => {
		saveProfiles(configDir, {
			default: agentEntry(ORG),
			other: { ...agentEntry(ORG), agent_id: AGENT_ID },
		});

		expect(agentTierProfile(configDir, "other")).toBe("other");
	});

	it("test_agent_tier_profile_when_no_profile_is_an_agent_then_none", () => {
		expect(agentTierProfile(configDir, "ops")).toBeUndefined();
	});
});
