// runRelay owns the reconnect loop and nothing at the process edge: the caller's
// signal stops it, its events go to the caller's sink and every seam is the
// caller's. These tests drive it over fakes.

import { describe, expect, it, vi } from "vitest";
import {
	BindNakReason,
	EmptyHookSecretError,
	HookHostnameMismatchError,
	RineApiError,
	TunnelBindError,
	UnsupportedTierError,
	UntrustedControlUrlError,
	agentLabelFor,
	runRelay,
} from "../../src/index.js";
import { resolveHook } from "../../src/funnel/relay-run-hook.js";
import type { RelayEvent, RelayRunDeps, RelaySeams } from "../../src/index.js";

const AGENT_ID = "11111111-1111-1111-1111-111111111111";
const AGENT_LABEL = "0h248h248h248h248h248h248h";

function hookRow(termination: string, hostname: string) {
	return {
		hook_name: "default",
		hostname,
		active: true,
		created_at: "2026-06-13T00:00:00Z",
		control_ws_url: "wss://funnel.rine.network/_funnel/v1",
		termination,
	};
}

const SHARED_EDGE = hookRow("shared_edge", "default.abc.edge.rine.network");
const ZERO_TRUST = hookRow(
	"zero_trust",
	`default.${AGENT_LABEL}.hook.rine.network`,
);

/** A tunnel that stays up until the relay closes it, then reports the close. */
function liveTunnel() {
	let onClose: ((c: { code: number; clean: boolean }) => void) | undefined;
	return {
		close: vi.fn(() => onClose?.({ code: 1000, clean: true })),
		onClose: (cb: typeof onClose) => {
			onClose = cb;
		},
	};
}

function setup(row: Record<string, unknown>, over: Partial<RelayRunDeps> = {}) {
	const events: RelayEvent[] = [];
	const controller = new AbortController();
	const tunnel = liveTunnel();
	const listener = { close: vi.fn(), port: 8443, openLocalPipe: vi.fn() };
	const seams = {
		connectTunnel: vi.fn(async () => tunnel),
		startTlsListener: vi.fn(async () => listener),
		cert: {
			buildIssueCertDeps: vi.fn(async () => ({})),
			ensureCert: vi.fn(async () => ({ certPem: "CERT", keyPem: "KEY" })),
			loadMeta: vi.fn(() => undefined),
			renewalDueWithJitter: vi.fn(() => false),
		},
		resolve4: vi.fn(async () => ["203.0.113.7"]),
		sleep: vi.fn(async () => {}),
	} as unknown as RelaySeams;
	const deps: RelayRunDeps = {
		configDir: "/fake/config",
		agentId: AGENT_ID,
		client: { get: vi.fn(async () => ({ items: [row] })) } as never,
		hookName: "default",
		port: 0,
		secret: "hook-secret",
		signal: controller.signal,
		onEvent: (e) => {
			events.push(e);
		},
		mintToken: vi.fn(async () => "token"),
		seams,
		...over,
	};
	return { deps, events, controller, tunnel, listener, seams };
}

const states = (events: RelayEvent[]) =>
	events.flatMap((e) => (e.type === "lifecycle" ? [e.data.state] : []));

describe("runRelay", () => {
	it("test_runRelay_signalAborted_closesTunnelAndListenerAndResolvesStopped", async () => {
		const { deps, events, controller, tunnel, listener, seams } =
			setup(ZERO_TRUST);
		const run = runRelay(deps);
		await vi.waitFor(() => expect(states(events)).toContain("listener_ready"));
		expect(seams.connectTunnel).toHaveBeenCalledTimes(1);
		controller.abort();
		await expect(run).resolves.toEqual({ reason: "stopped" });
		expect(tunnel.close).toHaveBeenCalled();
		expect(listener.close).toHaveBeenCalled();
		expect(states(events).at(-1)).toBe("stopped");
		expect(seams.connectTunnel).toHaveBeenCalledTimes(1);
	});

	it("test_runRelay_signalAlreadyAborted_opensNothingAndResolvesStopped", async () => {
		const { deps, controller, seams } = setup(SHARED_EDGE);
		controller.abort();
		await expect(runRelay(deps)).resolves.toEqual({ reason: "stopped" });
		expect(seams.connectTunnel).not.toHaveBeenCalled();
	});

	it("test_runRelay_emptySecret_throwsBeforeAnySocketOpens", async () => {
		const { deps, seams } = setup(ZERO_TRUST, { secret: "" });
		await expect(runRelay(deps)).rejects.toThrow(/empty secret/);
		expect(seams.cert.ensureCert).not.toHaveBeenCalled();
		expect(seams.connectTunnel).not.toHaveBeenCalled();
		expect(seams.startTlsListener).not.toHaveBeenCalled();
	});

	it("test_runRelay_unknownTier_throwsUnsupportedTierError", async () => {
		const { deps, seams } = setup(hookRow("quantum", "x.y.hook.rine.network"));
		await expect(runRelay(deps)).rejects.toBeInstanceOf(UnsupportedTierError);
		expect(seams.connectTunnel).not.toHaveBeenCalled();
	});

	it("test_runRelay_bindRevokedAndConfirmed_resolvesRevoked", async () => {
		const { deps, events, seams } = setup(SHARED_EDGE);
		vi.mocked(seams.connectTunnel).mockRejectedValue(
			Object.assign(new Error("binding rejected"), { revoked: true }),
		);
		await expect(runRelay(deps)).resolves.toEqual({ reason: "revoked" });
		expect(states(events).at(-1)).toBe("tunnel_revoked");
	});

	it("test_runRelay_sharedEdgeHook_runsNoCertOrListener", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		const run = runRelay(deps);
		await vi.waitFor(() =>
			expect(states(events)).toContain("tunnel_connected"),
		);
		controller.abort();
		await run;
		expect(states(events)).toContain("shared_edge_ready");
		expect(seams.cert.ensureCert).not.toHaveBeenCalled();
		expect(seams.startTlsListener).not.toHaveBeenCalled();
	});

	it("test_runRelay_relayEndsWithoutAbort_removesEveryAbortListenerItAdded", async () => {
		const { deps, controller, seams } = setup(SHARED_EDGE);
		const add = vi.spyOn(controller.signal, "addEventListener");
		const remove = vi.spyOn(controller.signal, "removeEventListener");
		vi.mocked(seams.connectTunnel).mockRejectedValue(
			Object.assign(new Error("binding rejected"), { revoked: true }),
		);
		await expect(runRelay(deps)).resolves.toEqual({ reason: "revoked" });
		const added = add.mock.calls
			.filter(([type]) => type === "abort")
			.map(([, listener]) => listener);
		expect(added.length).toBeGreaterThan(0);
		for (const listener of added)
			expect(remove).toHaveBeenCalledWith("abort", listener);
	});

	it("test_runRelay_agentHeld_pausesWaitsAndRebindsWithAFreshToken", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		vi.mocked(seams.connectTunnel)
			.mockRejectedValueOnce(new TunnelBindError(BindNakReason.Suspended))
			.mockImplementation(async () => liveTunnel() as never);
		const run = runRelay(deps);
		await vi.waitFor(() =>
			expect(states(events)).toContain("tunnel_connected"),
		);
		expect(states(events).indexOf("tunnel_paused")).toBeLessThan(
			states(events).indexOf("tunnel_connected"),
		);
		expect(deps.mintToken).toHaveBeenLastCalledWith({ force: true });
		controller.abort();
		await run;
	});

	it("test_relay_when_bind_nak_unavailable_retries_with_backoff_not_exits", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		vi.mocked(seams.connectTunnel)
			.mockRejectedValueOnce(new TunnelBindError(BindNakReason.Unavailable))
			.mockImplementation(async () => liveTunnel() as never);
		const run = runRelay(deps);
		await vi.waitFor(() =>
			expect(states(events)).toContain("tunnel_connected"),
		);
		expect(states(events).indexOf("tunnel_reconnecting")).toBeLessThan(
			states(events).indexOf("tunnel_connected"),
		);
		expect(states(events)).not.toContain("tunnel_revoked");
		expect(seams.sleep).toHaveBeenCalled();
		controller.abort();
		await expect(run).resolves.toEqual({ reason: "stopped" });
	});

	it("test_runRelay_abortDuringBackoff_endsTheWaitAndResolvesStopped", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		vi.mocked(seams.connectTunnel).mockRejectedValue(new Error("refused"));
		// A sleep that ignores its signal and never settles: only the relay's own race ends the wait.
		vi.mocked(seams.sleep).mockImplementation(() => new Promise<void>(() => {}));
		const run = runRelay(deps);
		await vi.waitFor(() =>
			expect(states(events)).toContain("tunnel_reconnecting"),
		);
		controller.abort();
		await expect(run).resolves.toEqual({ reason: "stopped" });
	});

	it("test_runRelay_eventSinkThrowsOrRejects_relayKeepsRunning", async () => {
		for (const sink of [
			() => {
				throw new Error("sink broke");
			},
			async () => {
				throw new Error("sink rejected");
			},
		]) {
			const { deps, controller, seams } = setup(SHARED_EDGE, {
				onEvent: sink,
			});
			const run = runRelay(deps);
			await vi.waitFor(() =>
				expect(seams.connectTunnel).toHaveBeenCalledTimes(1),
			);
			controller.abort();
			await expect(run).resolves.toEqual({ reason: "stopped" });
		}
	});

	it("test_runRelay_whitespaceSecret_throwsEmptyHookSecretError", async () => {
		const { deps } = setup(SHARED_EDGE, { secret: "  \n" });
		await expect(runRelay(deps)).rejects.toBeInstanceOf(EmptyHookSecretError);
	});

	it("test_runRelay_plaintextControlUrl_refusesBeforeSendingTheToken", async () => {
		const row = { ...SHARED_EDGE, control_ws_url: "ws://funnel.rine.network/x" };
		const { deps, seams } = setup(row);
		await expect(runRelay(deps)).rejects.toBeInstanceOf(
			UntrustedControlUrlError,
		);
		expect(deps.mintToken).not.toHaveBeenCalled();
		expect(seams.connectTunnel).not.toHaveBeenCalled();
	});

	it("test_runRelay_zeroTrustHostnameOfAnotherAgent_refusesWithoutRequestingACert", async () => {
		const row = hookRow(
			"zero_trust",
			"default.7mfb0gpp6c8dsaasre0asc7n3s.hook.rine.network",
		);
		const { deps, seams } = setup(row);
		await expect(runRelay(deps)).rejects.toBeInstanceOf(
			HookHostnameMismatchError,
		);
		expect(seams.cert.ensureCert).not.toHaveBeenCalled();
		expect(seams.startTlsListener).not.toHaveBeenCalled();
	});
});

/** A tunnel the broker closes at once with `code`, as a liveness teardown does. */
function closedTunnel(code: number) {
	return {
		close: vi.fn(),
		onClose: (cb: (c: { code: number; clean: boolean }) => void) =>
			cb({ code, clean: true }),
	};
}

const CLOSE_REVOKED = 4403;
const CLOSE_SUSPENDED = 4423;

describe("runRelay when the hook is deleted", () => {
	it("test_runRelay_hookDeletedWhileBound_resolvesRevokedWithoutRebinding", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		vi.mocked(seams.connectTunnel).mockResolvedValue(
			closedTunnel(CLOSE_REVOKED) as never,
		);
		vi.mocked(deps.client.get)
			.mockResolvedValueOnce({ items: [SHARED_EDGE] } as never)
			.mockResolvedValue({ items: [] } as never);
		// A relay that retries a deleted hook would spin on the instant mocked sleep: stop it after a few
		// reconnects so the failure is the assertion below, not an out-of-memory worker.
		vi.mocked(seams.sleep).mockImplementation(async () => {
			if (vi.mocked(seams.sleep).mock.calls.length >= 3) controller.abort();
		});
		await expect(runRelay(deps)).resolves.toEqual({ reason: "revoked" });
		expect(states(events).at(-1)).toBe("tunnel_revoked");
		expect(seams.connectTunnel).toHaveBeenCalledTimes(1);
		expect(seams.sleep).not.toHaveBeenCalled();
	});

	it("test_runRelay_hookNeverExisted_keepsRetryingUntilStopped", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		vi.mocked(deps.client.get).mockResolvedValue({ items: [] } as never);
		vi.mocked(seams.sleep).mockImplementation(
			() => new Promise<void>(() => {}),
		);
		const run = runRelay(deps);
		await vi.waitFor(() =>
			expect(states(events)).toContain("tunnel_reconnecting"),
		);
		controller.abort();
		await expect(run).resolves.toEqual({ reason: "stopped" });
		expect(seams.connectTunnel).not.toHaveBeenCalled();
	});

	it.each([
		["a network fault", () => Promise.reject(new TypeError("fetch failed"))],
		["a 503", () => Promise.reject(new RineApiError(503, "unavailable"))],
		["a body without items", () => Promise.resolve({})],
	])(
		"test_runRelay_hookLookupFails_%s_retriesInsteadOfRevoking",
		async (_name, failure) => {
			const { deps, events, controller, seams } = setup(SHARED_EDGE);
			vi.mocked(seams.connectTunnel)
				.mockResolvedValueOnce(closedTunnel(CLOSE_REVOKED) as never)
				.mockImplementation(async () => liveTunnel() as never);
			vi.mocked(deps.client.get)
				.mockResolvedValueOnce({ items: [SHARED_EDGE] } as never)
				.mockImplementationOnce(failure as never)
				.mockResolvedValue({ items: [SHARED_EDGE] } as never);
			const run = runRelay(deps);
			await vi.waitFor(() =>
				expect(seams.connectTunnel).toHaveBeenCalledTimes(2),
			);
			expect(states(events)).not.toContain("tunnel_revoked");
			expect(states(events)).toContain("tunnel_reconnecting");
			controller.abort();
			await expect(run).resolves.toEqual({ reason: "stopped" });
		},
	);

	it("test_runRelay_agentHeldWhileBound_pausesInsteadOfRevoking", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		vi.mocked(seams.connectTunnel)
			.mockResolvedValueOnce(closedTunnel(CLOSE_SUSPENDED) as never)
			.mockImplementation(async () => liveTunnel() as never);
		const run = runRelay(deps);
		await vi.waitFor(() =>
			expect(seams.connectTunnel).toHaveBeenCalledTimes(2),
		);
		expect(states(events)).toContain("tunnel_paused");
		expect(states(events)).not.toContain("tunnel_revoked");
		controller.abort();
		await expect(run).resolves.toEqual({ reason: "stopped" });
	});

	it("test_runRelay_hookListRefusedAsHeld_pausesInsteadOfRevoking", async () => {
		const { deps, events, controller, seams } = setup(SHARED_EDGE);
		const held = new RineApiError(403, "held", undefined, undefined, {
			error: "agent_suspended",
		});
		vi.mocked(seams.connectTunnel)
			.mockResolvedValueOnce(closedTunnel(CLOSE_REVOKED) as never)
			.mockImplementation(async () => liveTunnel() as never);
		vi.mocked(deps.client.get)
			.mockResolvedValueOnce({ items: [SHARED_EDGE] } as never)
			.mockRejectedValueOnce(held as never)
			.mockResolvedValue({ items: [SHARED_EDGE] } as never);
		const run = runRelay(deps);
		await vi.waitFor(() =>
			expect(seams.connectTunnel).toHaveBeenCalledTimes(2),
		);
		expect(states(events)).toContain("tunnel_paused");
		expect(states(events)).not.toContain("tunnel_revoked");
		controller.abort();
		await expect(run).resolves.toEqual({ reason: "stopped" });
	});
});

describe("agentLabelFor", () => {
	it.each([
		["11111111-1111-1111-1111-111111111111", "0h248h248h248h248h248h248h"],
		["f47ac10b-58cc-4372-a567-0e02b2c3d479", "7mfb0gpp6c8dsaasre0asc7n3s"],
		["ffffffff-ffff-ffff-ffff-ffffffffffff", "7zzzzzzzzzzzzzzzzzzzzzzzzz"],
	])("test_agentLabelFor_%s_matchesTheServerLabel", (id, label) => {
		expect(agentLabelFor(id)).toBe(label);
		expect(agentLabelFor(id.toUpperCase())).toBe(label);
	});
});

describe("resolveHook", () => {
	it("test_resolveHook_bodyWithoutItems_reportsTheMissingHook", async () => {
		const client = { get: vi.fn(async () => ({})) } as never;
		await expect(resolveHook(client, AGENT_ID, "default")).rejects.toThrow(
			/No funnel hook 'default' found/,
		);
	});
});
