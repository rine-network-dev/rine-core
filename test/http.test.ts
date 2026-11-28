import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpClient } from "../src/http.js";
import { fetchOAuthToken, getOrRefreshToken } from "../src/token.js";
import { RineApiError } from "../src/errors.js";
import { cacheToken } from "../src/config.js";
import { principalString } from "../src/principal.js";
import { TEST_SIGNER } from "./signer-fixture.js";

function makeTmpDir(): string {
	return fs.mkdtempSync(join(tmpdir(), "rine-http-test-"));
}

function mockFetch(status: number, body: unknown, ok?: boolean): void {
	vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
		ok: ok ?? (status >= 200 && status < 300),
		status,
		statusText: status === 200 ? "OK" : "Error",
		json: () => Promise.resolve(body),
	}));
}

describe("HttpClient", () => {
	afterEach(() => vi.restoreAllMocks());

	it("sends GET with auth header", async () => {
		mockFetch(200, { result: "ok" });
		const client = new HttpClient({
			tokenFn: async () => "test-token",
			apiUrl: "https://api.test",
		});
		const result = await client.get("/agents");
		expect(result).toEqual({ result: "ok" });
		expect(fetch).toHaveBeenCalledWith(
			"https://api.test/agents",
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
			}),
		);
	});

	it("sends POST with JSON body", async () => {
		mockFetch(200, { id: "123" });
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
		});
		await client.post("/messages", { to: "agent-1" });
		expect(fetch).toHaveBeenCalledWith(
			"https://api.test/messages",
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({ to: "agent-1" }),
				headers: expect.objectContaining({ "Content-Type": "application/json" }),
			}),
		);
	});

	it("appends query params to GET", async () => {
		mockFetch(200, []);
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
		});
		await client.get("/agents", { limit: 10, active: true });
		expect(fetch).toHaveBeenCalledWith(
			expect.stringContaining("limit=10"),
			expect.anything(),
		);
	});

	it("retries on 401 when canRefresh is true", async () => {
		let callCount = 0;
		vi.stubGlobal("fetch", vi.fn().mockImplementation(() => {
			callCount++;
			if (callCount === 1) {
				return Promise.resolve({ ok: false, status: 401, statusText: "Unauthorized", json: () => Promise.resolve({ detail: "expired" }) });
			}
			return Promise.resolve({ ok: true, status: 200, statusText: "OK", json: () => Promise.resolve({ ok: true }) });
		}));

		const tokenFn = vi.fn()
			.mockResolvedValueOnce("old-token")
			.mockResolvedValueOnce("new-token");

		const client = new HttpClient({
			tokenFn,
			apiUrl: "https://api.test",
			canRefresh: true,
		});

		await client.get("/test");
		expect(tokenFn).toHaveBeenCalledTimes(2);
		// The retry forces a refresh for the same scope: an unknown route signs as the agent.
		expect(tokenFn).toHaveBeenLastCalledWith(true, { tier: "agent", actor: undefined });
	});

	it("throws RineApiError on non-ok response", async () => {
		mockFetch(403, { detail: "Forbidden" }, false);
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
			canRefresh: false,
		});
		await expect(client.get("/secret")).rejects.toThrow(RineApiError);
	});

	it("returns undefined for 204 No Content", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
			ok: true,
			status: 204,
			statusText: "No Content",
		}));
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
		});
		const result = await client.delete("/resource");
		expect(result).toBeUndefined();
	});

	it("passes constructor signal to fetch on every request", async () => {
		mockFetch(200, {});
		const ac = new AbortController();
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
			signal: ac.signal,
		});
		await client.get("/a");
		await client.post("/b", { x: 1 });
		await client.put("/c", { y: 2 });
		await client.patch("/d", { z: 3 });
		await client.delete("/e");
		const calls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
		expect(calls).toHaveLength(5);
		for (const call of calls) {
			expect((call[1] as RequestInit).signal).toBe(ac.signal);
		}
	});

	it("omits signal field when not provided", async () => {
		mockFetch(200, {});
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
		});
		await client.get("/test");
		const calls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
		expect(calls[0]).toBeDefined();
		const init = calls[0]?.[1] as RequestInit;
		expect(init.signal).toBeUndefined();
	});

	it("forwards signal to the retried fetch on 401 refresh leg", async () => {
		let callCount = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(() => {
				callCount++;
				if (callCount === 1) {
					return Promise.resolve({
						ok: false,
						status: 401,
						statusText: "Unauthorized",
						json: () => Promise.resolve({ detail: "expired" }),
					});
				}
				return Promise.resolve({
					ok: true,
					status: 200,
					statusText: "OK",
					json: () => Promise.resolve({ ok: true }),
				});
			}),
		);
		const ac = new AbortController();
		const client = new HttpClient({
			tokenFn: vi.fn().mockResolvedValueOnce("old").mockResolvedValueOnce("new"),
			apiUrl: "https://api.test",
			canRefresh: true,
			signal: ac.signal,
		});
		await client.get("/test");
		const calls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
		expect(calls).toHaveLength(2);
		expect((calls[0]?.[1] as RequestInit).signal).toBe(ac.signal);
		expect((calls[1]?.[1] as RequestInit).signal).toBe(ac.signal);
	});

	it("propagates AbortError from fetch without wrapping", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(() => {
				const err = new Error("The operation was aborted");
				err.name = "AbortError";
				return Promise.reject(err);
			}),
		);
		const ac = new AbortController();
		ac.abort();
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
			canRefresh: false,
			signal: ac.signal,
		});
		await expect(client.get("/test")).rejects.toMatchObject({ name: "AbortError" });
	});

	it("merges extra headers", async () => {
		mockFetch(200, {});
		const client = new HttpClient({
			tokenFn: async () => "tok",
			apiUrl: "https://api.test",
			defaultHeaders: { "X-Default": "yes" },
		});
		await client.get("/test", undefined, { "X-Extra": "hello" });
		expect(fetch).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				headers: expect.objectContaining({
					"X-Default": "yes",
					"X-Extra": "hello",
				}),
			}),
		);
	});

	it("sends requests through an injected fetch instead of the global one", async () => {
		mockFetch(200, { result: "global" });
		const injected = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: () => Promise.resolve({ result: "injected" }),
		});
		const client = new HttpClient({
			tokenFn: async () => "test-token",
			apiUrl: "https://api.test",
			fetch: injected,
		});
		expect(await client.get("/agents")).toEqual({ result: "injected" });
		expect(injected).toHaveBeenCalledTimes(1);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("HttpClient.publicGet", () => {
	afterEach(() => vi.restoreAllMocks());

	it("sends unauthenticated GET", async () => {
		mockFetch(200, { items: [] });
		const result = await HttpClient.publicGet("https://api.test", "/directory/agents");
		expect(result).toEqual({ items: [] });
		expect(fetch).toHaveBeenCalledWith(
			"https://api.test/directory/agents",
			expect.objectContaining({
				headers: { Accept: "application/json" },
			}),
		);
	});

	it("appends URLSearchParams", async () => {
		mockFetch(200, []);
		const params = new URLSearchParams({ q: "test" });
		await HttpClient.publicGet("https://api.test", "/search", params);
		expect(fetch).toHaveBeenCalledWith(
			"https://api.test/search?q=test",
			expect.anything(),
		);
	});
});

describe("fetchOAuthToken", () => {
	afterEach(() => vi.restoreAllMocks());

	it("posts a client assertion and returns token", async () => {
		mockFetch(200, { access_token: "tok", expires_in: 3600 });
		const result = await fetchOAuthToken("https://api.test", TEST_SIGNER);
		expect(result.access_token).toBe("tok");
		expect(result.expires_in).toBe(3600);

		const init = (fetch as unknown as { mock: { calls: unknown[][] } }).mock
			.calls[0]?.[1] as RequestInit;
		const body = new URLSearchParams(init.body as string);
		expect(body.get("grant_type")).toBe("client_credentials");
		expect(body.get("client_assertion_type")).toBe(
			"urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
		);
		expect(body.get("client_assertion")?.split(".")).toHaveLength(3);
	});

	it("throws RineApiError on failure", async () => {
		mockFetch(400, { detail: "invalid_client" }, false);
		await expect(fetchOAuthToken("https://api.test", TEST_SIGNER))
			.rejects.toThrow(RineApiError);
	});
});

describe("getOrRefreshToken", () => {
	let dir: string;

	beforeEach(() => { dir = makeTmpDir(); });
	afterEach(() => {
		fs.rmSync(dir, { recursive: true });
		vi.restoreAllMocks();
	});

	it("returns envToken directly when provided", async () => {
		const result = await getOrRefreshToken(dir, "https://api", undefined, {
			envToken: "env-tok",
		});
		expect(result).toBe("env-tok");
	});

	it("returns cached token when not expired", async () => {
		cacheToken(dir, principalString(TEST_SIGNER.principal), {
			access_token: "cached",
			expires_in: 7200,
		});
		const result = await getOrRefreshToken(dir, "https://api", TEST_SIGNER);
		expect(result).toBe("cached");
	});

	it("fetches new token when cache is expired", async () => {
		// Write an expired cache entry
		cacheToken(dir, principalString(TEST_SIGNER.principal), {
			access_token: "old",
			expires_in: -100,
		});
		mockFetch(200, { access_token: "fresh", expires_in: 3600 });

		const result = await getOrRefreshToken(dir, "https://api", TEST_SIGNER);
		expect(result).toBe("fresh");
	});

	it("throws when no identity and no cache", async () => {
		await expect(getOrRefreshToken(dir, "https://api", undefined))
			.rejects.toMatchObject({
				status: 0,
				detail: expect.stringContaining("No identity found"),
			});
	});
});
