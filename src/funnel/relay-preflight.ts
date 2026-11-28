/**
 * Checks the relay runs before it opens anything, shared by the CLI's `rine relay`
 * and the SDK's `client.funnel.serve` so both refuse in the same words.
 */

/**
 * Parse a port into a valid TCP port. `0` is accepted as "OS-assign an ephemeral
 * port", never coerced to a default; a non-integer or out-of-range value throws a
 * clear `TypeError`. `name` is how the caller's surface spells it (`--port`).
 */
export function parsePort(raw: string, name = "port"): number {
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 0 || port > 65_535) {
		throw new TypeError(`Invalid ${name} '${raw}': expected an integer 0-65535.`);
	}
	return port;
}

/** The refusal when the agent's identity keys are not under the config dir. */
export function missingKeysMessage(
	shownConfigDir: string,
	agentId: string,
): string {
	return `Agent identity keys not found under ${shownConfigDir}/keys/${agentId}/ — register first.`;
}
