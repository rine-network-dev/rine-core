// rine Funnel hook control plane (create, list, delete), shared by every surface
// that manages a hook: the CLI, the MCP server and the SDKs.
//
// Creation:
// The HMAC secret is generated client-side and saved BEFORE the POST, because
// the allocation is not idempotent; the POST carries only the hook name and the
// tier, never the secret. A failed POST puts the local secret file back the way
// it was, byte for byte: the prior secret of an existing hook survives, and a
// new name leaves no orphan secret behind. The whole snapshot → save → POST →
// rollback runs under a per-hook lock that nobody waits for, so two creates of
// one name never interleave; the second fails at once.
//
// Deletion purges the local secret only after the server accepted the DELETE,
// so a refused delete (404, 403) leaves the secret of a hook that still exists.
// It takes the same lock, so a delete never purges the secret a running create
// of that name has just written.

import type {
	FunnelTier,
	HookCreated,
	HookListResponse,
} from "../api-types.js";
import { type FileLockTiming, withFileLock } from "../file-lock.js";
import type { HttpClient } from "../http.js";
import {
	HOOK_CREATE_LOCK_STALE_MS,
	HookCreateInProgressError,
	HookSecretPurgeError,
} from "./hook-errors.js";
import {
	deleteHookSecret,
	funnelAgentId,
	generateHookSecret,
	hookNameError,
	hookSecretPath,
	saveHookSecret,
	snapshotHookSecret,
	sweepHookSecretTemps,
} from "./hook-key-store.js";

/**
 * A fresh lock is a live create, so nobody waits for it (`timeoutMs: 0`: the lock
 * is never awaited across the POST); a lock whose holder died on this host is taken
 * over at once, and any other older than {@link HOOK_CREATE_LOCK_STALE_MS} is a
 * crashed create's.
 */
const CREATE_LOCK: FileLockTiming = {
	staleMs: HOOK_CREATE_LOCK_STALE_MS,
	timeoutMs: 0,
	pollMs: 0,
};

/** Run `fn` under the per-hook lock; a holder already there fails it at once. */
function withHookLock<T>(
	configDir: string,
	id: string,
	name: string,
	fn: () => Promise<T>,
): Promise<T> {
	const lockPath = `${hookSecretPath(configDir, id, name)}.lock`;
	return withFileLock(
		lockPath,
		CREATE_LOCK,
		fn,
		() => new HookCreateInProgressError(name, id, lockPath),
	);
}

export interface HookCreateResult {
	/** The server's record of the allocated hook. */
	created: HookCreated;
	/** The new 64-hex HMAC secret; shown to the operator once. */
	secret: string;
	/** Where the secret is stored on this machine. */
	storedAt: string;
}

/**
 * Allocate a funnel hook for `agentId`. With no `tier` the POST sends `null`,
 * which lets the server resolve the default for the org's trust tier.
 *
 * @throws {TypeError} `agentId` is not a UUID, or `name` breaks the create rule.
 * @throws {HookCreateInProgressError} another create of this hook holds the lock.
 * @throws {HookSecretStoreError} the existing secret cannot be read back; nothing was written.
 */
export async function createHook(
	client: Pick<HttpClient, "post">,
	configDir: string,
	agentId: string,
	name: string,
	tier?: FunnelTier,
): Promise<HookCreateResult> {
	const id = funnelAgentId(agentId);
	const nameProblem = hookNameError(name);
	if (nameProblem !== null) throw new TypeError(nameProblem);
	return withHookLock(configDir, id, name, async () => {
		sweepHookSecretTemps(configDir, id, name);
		const prior = snapshotHookSecret(configDir, id, name);
		const secret = generateHookSecret();
		const storedAt = saveHookSecret(configDir, id, name, secret);
		try {
			const created = (await client.post(`/agents/${id}/funnel/hooks`, {
				hook_name: name,
				tier: tier ?? null,
			})) as HookCreated;
			return { created, secret, storedAt };
		} catch (err) {
			try {
				if (prior === undefined) deleteHookSecret(configDir, id, name);
				else saveHookSecret(configDir, id, name, prior);
			} catch {
				// The POST error is the one the caller acts on; a secret file that
				// cannot be put back is a local leftover, never a reason to hide why
				// the create failed.
			}
			throw err;
		}
	});
}

/**
 * List the hooks of `agentId`. The response carries no secrets, and this never
 * reads the local secret store. `query` is the wire query string
 * (`include_inactive`); omit it for the server's default (active hooks only).
 */
export async function listHooks(
	client: Pick<HttpClient, "get">,
	agentId: string,
	query: { include_inactive?: boolean } = {},
): Promise<HookListResponse> {
	return (await client.get(
		`/agents/${funnelAgentId(agentId)}/funnel/hooks`,
		query,
	)) as HookListResponse;
}

/**
 * Delete the hook `name` of `agentId`, then purge its local secret. The purge
 * runs only after a 2xx; any throw from the DELETE leaves the secret in place.
 *
 * @throws {TypeError} `agentId` is not a UUID, or `name` breaks the server's pattern
 *   (checked before the server is called).
 * @throws {HookCreateInProgressError} a create of this hook holds the lock; nothing was sent.
 * @throws {HookSecretPurgeError} the server deleted the hook but the local secret stayed.
 */
export async function deleteHook(
	client: Pick<HttpClient, "delete">,
	configDir: string,
	agentId: string,
	name: string,
): Promise<void> {
	const id = funnelAgentId(agentId);
	const path = hookSecretPath(configDir, id, name);
	await withHookLock(configDir, id, name, async () => {
		await client.delete(`/agents/${id}/funnel/hooks/${name}`);
		try {
			deleteHookSecret(configDir, id, name);
		} catch (cause) {
			throw new HookSecretPurgeError(name, path, cause);
		}
	});
}
