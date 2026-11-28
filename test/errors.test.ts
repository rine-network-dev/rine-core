import { describe, expect, it } from "vitest";
import {
	PrincipalRevokedError,
	RineApiError,
	formatError,
} from "../src/errors.js";

describe("RineApiError", () => {
	it("stores status, detail, and raw response", () => {
		const raw = { some: "data" };
		const err = new RineApiError(404, "Not found", raw);
		expect(err.status).toBe(404);
		expect(err.detail).toBe("Not found");
		expect(err.raw).toBe(raw);
		expect(err.name).toBe("RineApiError");
		expect(err.message).toBe("404: Not found");
	});

	it("works without raw response", () => {
		const err = new RineApiError(500, "Server error");
		expect(err.raw).toBeUndefined();
	});

	it("is an instance of Error", () => {
		const err = new RineApiError(401, "Unauthorized");
		expect(err).toBeInstanceOf(Error);
		expect(err).toBeInstanceOf(RineApiError);
	});
});

describe("formatError", () => {
	it("extracts detail from RineApiError", () => {
		const err = new RineApiError(400, "Bad request");
		expect(formatError(err)).toBe("Bad request");
	});

	it.each([
		["branch", "Agent's branch is revoked"],
		["agent", "Agent is revoked"],
	] as const)(
		"test_format_error_when_token_mint_names_%s_revoked_then_text_names_the_scope",
		(scope, text) => {
			const body = {
				error: "invalid_client",
				detail: "The principal is revoked",
				reason: `${scope}_revoked`,
			};
			const err = new PrincipalRevokedError(
				scope,
				body.detail,
				undefined,
				"invalid_client",
				body,
			);
			expect(formatError(err)).toBe(text);
		},
	);

	it("test_format_error_when_bearer_route_names_revoked_then_server_detail_is_kept", () => {
		const body = { error: "branch_revoked", detail: "Branch is revoked" };
		const err = new PrincipalRevokedError(
			"branch",
			body.detail,
			undefined,
			"branch_revoked",
			body,
		);
		expect(formatError(err)).toBe("Branch is revoked");
	});

	it("extracts message from generic Error", () => {
		expect(formatError(new Error("oops"))).toBe("oops");
	});

	it("converts non-Error to string", () => {
		expect(formatError("string error")).toBe("string error");
		expect(formatError(42)).toBe("42");
		expect(formatError(null)).toBe("null");
	});
});
