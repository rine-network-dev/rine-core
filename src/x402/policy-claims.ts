// The signed claim set of a spend policy: the policy fields bound to one agent,
// in the restricted JCS profile. ./policy-store.js stores it inside a compact JWS;
// ./policy-trust.js signs and checks it.
import type { JcsObject, JcsValue } from "../crypto/jws.js";
import { X402Error, X402_ERROR } from "./errors.js";
import { validatePolicy } from "./policy.js";
import type { PaymentPolicy } from "./types.js";

/** The signed claim names, sorted: exactly these, no more and no fewer. */
const CLAIM_KEYS = [
	"agent",
	"assets",
	"auto_below",
	"auto_pay",
	"daily",
	"iat",
	"networks",
	"per_tx",
	"repay",
] as const;

function refuse(message: string): never {
	throw new X402Error(X402_ERROR.INVALID_POLICY, message);
}

function joinList(values: string[]): string {
	for (const value of values) {
		if (value === "" || value.includes(",")) {
			refuse(`Policy list entry cannot be signed: ${JSON.stringify(value)}`);
		}
	}
	return [...values].sort().join(",");
}

const splitList = (text: string): string[] =>
	text === "" ? [] : text.split(",");

/** The signed claims of `policy` for `agentId`, stamped `iat` (Unix seconds). */
export function policyClaims(
	policy: PaymentPolicy,
	agentId: string,
	iat: number,
): JcsObject {
	validatePolicy(policy);
	return {
		agent: agentId,
		per_tx: policy.perTxCap,
		daily: policy.dailyCap,
		auto_below: policy.autoPayThreshold,
		assets: joinList(policy.allowedAssets),
		networks: joinList(policy.allowedNetworks),
		auto_pay: policy.autoPay === false ? 0 : 1,
		repay: policy.allowRepay === true ? 1 : 0,
		iat,
	};
}

function flag(value: JcsValue | undefined, name: string): boolean {
	if (value === 0) return false;
	if (value === 1) return true;
	return refuse(`Policy claim '${name}' must be 0 or 1`);
}

/** The agent, policy and `iat` a claim set names; throws on any claim outside the format. */
export function claimsPolicy(claims: JcsObject): {
	agentId: string;
	policy: PaymentPolicy;
	iat: number;
} {
	if (Object.keys(claims).sort().join() !== CLAIM_KEYS.join()) {
		refuse("Signed policy carries an unexpected claim set");
	}
	const text = (name: string): string => {
		const value = claims[name];
		return typeof value === "string"
			? value
			: refuse(`Policy claim '${name}' must be a string`);
	};
	const iat = claims.iat;
	if (typeof iat !== "number") refuse("Policy claim 'iat' must be a number");
	const policy: PaymentPolicy = {
		perTxCap: text("per_tx"),
		dailyCap: text("daily"),
		allowedAssets: splitList(text("assets")),
		allowedNetworks: splitList(text("networks")),
		autoPayThreshold: text("auto_below"),
		autoPay: flag(claims.auto_pay, "auto_pay"),
		allowRepay: flag(claims.repay, "repay"),
	};
	validatePolicy(policy);
	return { agentId: text("agent"), policy, iat };
}
