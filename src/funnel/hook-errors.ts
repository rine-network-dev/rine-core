// The refusals of the local hook-secret store: a create that cannot safely touch
// the stored secret, and a delete whose server side succeeded but whose local
// purge did not. Each carries the path involved so a surface can show it.
// Mirrors the Python SDK's `rine.errors` (the sentences are byte-identical).

/**
 * The one sentence every surface (CLI, MCP) gives for a hook name that breaks a
 * naming rule: `problem` is the reason `hookNameError` or `hookNamePatternError` returned.
 */
export function invalidHookNameMessage(name: string, problem: string): string {
	return `Invalid hook name '${name}': ${problem}.`;
}

/** The hook-secret store refused to read or change a secret file. */
export class HookSecretStoreError extends Error {
	constructor(
		message: string,
		readonly path: string,
	) {
		super(message);
		this.name = "HookSecretStoreError";
	}

	/** The existing secret cannot be snapshotted, so the create never starts. */
	static unreadable(path: string, reason: string): HookSecretStoreError {
		return new HookSecretStoreError(
			`Cannot read the existing hook secret at ${path}: ${reason}; the create was not attempted.`,
			path,
		);
	}
}

/** How long an unreleased create lock stays a live create's before it is taken over. */
export const HOOK_CREATE_LOCK_STALE_MS = 600_000;

/** A second create of the same hook, for the same agent, found the first still running. */
export class HookCreateInProgressError extends HookSecretStoreError {
	constructor(hookName: string, agentId: string, lockPath: string) {
		super(
			`Another create of hook '${hookName}' for agent ${agentId} is in progress; retry when it finishes. If none is running, the lock at ${lockPath} is a crashed create's: it is taken over once it is ${HOOK_CREATE_LOCK_STALE_MS / 60_000} minutes old, or remove the file.`,
			lockPath,
		);
		this.name = "HookCreateInProgressError";
	}
}

/** The server deleted the hook, but its local secret could not be removed. */
export class HookSecretPurgeError extends HookSecretStoreError {
	constructor(hookName: string, path: string, cause: unknown) {
		super(
			`Hook '${hookName}' was deleted on the server, but its local secret at ${path} could not be removed: ${
				cause instanceof Error ? cause.message : String(cause)
			}.`,
			path,
		);
		this.name = "HookSecretPurgeError";
		this.cause = cause;
	}
}
