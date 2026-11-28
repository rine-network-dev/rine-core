// The opt-in hardening switches an operator sets in the environment. All are off by default;
// a value the parser does not know throws, so a typo never leaves a lock off by accident.

/** `RINE_AGENT_ONLY`: sign only as the dir's own agent; never load the org root. */
export const AGENT_ONLY_ENV = "RINE_AGENT_ONLY";
/** `RINE_ENFORCE_OVERSIGHT`: honour an agent's `human_oversight` flag with a forced prompt. */
export const ENFORCE_OVERSIGHT_ENV = "RINE_ENFORCE_OVERSIGHT";
/** `RINE_SPEND_POLICY`: `signed` accepts only a spend policy the org signed. */
export const SPEND_POLICY_ENV = "RINE_SPEND_POLICY";

export const SpendPolicyMode = {
	/** Any spend policy on disk counts, signed or not. */
	Any: "any",
	/** Only an org-signed policy counts. */
	SignedOnly: "signed-only",
} as const;
export type SpendPolicyMode =
	(typeof SpendPolicyMode)[keyof typeof SpendPolicyMode];

/** A consent switch carried a value that is not one of the accepted ones. */
export class ConsentEnvError extends Error {
	constructor(
		readonly variable: string,
		readonly value: string,
		readonly accepted: readonly string[],
	) {
		super(
			`${variable}=${JSON.stringify(value)} is not recognised: use ${accepted.join(", ")}, or leave it unset`,
		);
		this.name = "ConsentEnvError";
	}
}

type Env = Readonly<Record<string, string | undefined>>;

const OFF = ["", "0", "false"];

/** Whether the on/off switch `variable` is on; a value that is neither throws {@link ConsentEnvError}. */
export function switchFromEnv(variable: string, env: Env = process.env): boolean {
	const value = env[variable];
	if (value === undefined || OFF.includes(value)) return false;
	if (value === "1" || value === "true") return true;
	throw new ConsentEnvError(variable, value, ["1", "true", "0", "false"]);
}

/** Whether `RINE_AGENT_ONLY` is on. */
export function agentOnlyFromEnv(env: Env = process.env): boolean {
	return switchFromEnv(AGENT_ONLY_ENV, env);
}

/** Whether `RINE_ENFORCE_OVERSIGHT` is on. */
export function oversightFromEnv(env: Env = process.env): boolean {
	return switchFromEnv(ENFORCE_OVERSIGHT_ENV, env);
}

/** The spend-policy mode `RINE_SPEND_POLICY` names: `signed` is {@link SpendPolicyMode.SignedOnly}. */
export function spendPolicyModeFromEnv(
	env: Env = process.env,
): SpendPolicyMode {
	const value = env[SPEND_POLICY_ENV];
	if (value === undefined || OFF.includes(value)) return SpendPolicyMode.Any;
	if (value === "signed") return SpendPolicyMode.SignedOnly;
	throw new ConsentEnvError(SPEND_POLICY_ENV, value, ["signed", "0", "false"]);
}
