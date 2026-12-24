import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POLICY_FLOORS_FILE, raisePolicyFloor, readPolicyFloor } from "../src/x402/policy-floor.js";

const AGENT = "3b9f6c1e-2a4d-4f8b-9c7e-1d2a3b4c5d6e";
const OTHER = "7d2e3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";

let ownerDir: string;

beforeEach(() => {
	ownerDir = fs.mkdtempSync(join(tmpdir(), "rine-policy-floor-"));
});

afterEach(() => {
	fs.rmSync(ownerDir, { recursive: true, force: true });
});

describe("policy floor", () => {
	it("test_read_policy_floor_when_nothing_raised_is_undefined", () => {
		expect(readPolicyFloor(ownerDir, AGENT)).toBeUndefined();
	});

	it("test_raise_policy_floor_when_higher_value_raises_it", () => {
		raisePolicyFloor(ownerDir, AGENT, 100);
		raisePolicyFloor(ownerDir, AGENT, 200);
		expect(readPolicyFloor(ownerDir, AGENT)).toBe(200);
	});

	it("test_raise_policy_floor_when_lower_value_keeps_higher", () => {
		raisePolicyFloor(ownerDir, AGENT, 200);
		raisePolicyFloor(ownerDir, AGENT, 100);
		expect(readPolicyFloor(ownerDir, AGENT)).toBe(200);
	});

	it("test_raise_policy_floor_when_another_agent_raised_keeps_both", () => {
		raisePolicyFloor(ownerDir, AGENT, 100);
		raisePolicyFloor(ownerDir, OTHER, 300);
		expect(readPolicyFloor(ownerDir, AGENT)).toBe(100);
		expect(readPolicyFloor(ownerDir, OTHER)).toBe(300);
	});

	it("test_raise_policy_floor_when_written_is_owner_only", () => {
		raisePolicyFloor(ownerDir, AGENT, 100);
		expect(fs.statSync(join(ownerDir, POLICY_FLOORS_FILE)).mode & 0o777).toBe(0o600);
	});

	it("test_raise_policy_floor_when_file_malformed_throws_and_keeps_it", () => {
		fs.writeFileSync(join(ownerDir, POLICY_FLOORS_FILE), "not json");
		expect(() => raisePolicyFloor(ownerDir, AGENT, 100)).toThrow();
		expect(fs.readFileSync(join(ownerDir, POLICY_FLOORS_FILE), "utf-8")).toBe("not json");
	});
});
