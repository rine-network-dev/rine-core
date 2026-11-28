// What `runRelay` refuses to do, before or at start. Every refusal here is
// FATAL: the relay never retries it, because retrying cannot change the answer.
// The sentences are surface-neutral; a host that words them differently (the
// CLI's `rine relay`) maps these classes to its own.

/** Base of every refusal `runRelay` throws instead of entering its reconnect loop. */
export class RelayFatalError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "RelayFatalError";
	}
}

/**
 * This build serves the zero-trust and shared-edge tiers; an UNKNOWN
 * `termination` value from a newer backend is thrown (not retried) so the relay
 * never enters a backoff loop it cannot escape.
 */
export class UnsupportedTierError extends RelayFatalError {
	constructor(readonly tier: string) {
		super(
			`This hook uses a TLS-termination mode ('${tier}') this relay build does not support.`,
		);
		this.name = "UnsupportedTierError";
	}
}

/**
 * A relay running with an empty HMAC secret is forgeable: an attacker who
 * controls the body computes HMAC("", body) and self-sends a "verified"
 * rine.v1.webhook. The relay never opens a listener without a secret.
 */
export class EmptyHookSecretError extends RelayFatalError {
	constructor(readonly hookName: string) {
		super(
			`No hook secret for '${hookName}': refusing to start the relay with an empty secret.`,
		);
		this.name = "EmptyHookSecretError";
	}
}

/** The control URL the server named is not a `wss:` URL, so the bearer would travel in the clear. */
export class UntrustedControlUrlError extends RelayFatalError {
	constructor(hookName: string) {
		super(
			`The server's control URL for hook '${hookName}' is not a wss:// URL; refusing to send the relay's token to it.`,
		);
		this.name = "UntrustedControlUrlError";
	}
}

/** The zero-trust hostname the server named belongs to another agent. */
export class HookHostnameMismatchError extends RelayFatalError {
	constructor(hookName: string, agentId: string) {
		super(
			`The server's hostname for hook '${hookName}' does not belong to agent ${agentId}; refusing to request a certificate for it.`,
		);
		this.name = "HookHostnameMismatchError";
	}
}

/** The HMAC secret trimmed, or {@link EmptyHookSecretError} when nothing is left of it. */
export function requireRelaySecret(
	secret: string | undefined,
	hookName: string,
): string {
	const trimmed = secret?.trim() ?? "";
	if (trimmed.length === 0) throw new EmptyHookSecretError(hookName);
	return trimmed;
}
