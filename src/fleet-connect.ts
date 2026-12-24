// `rine fleet connect`: an agent holding the org root signs an org up to a rine fleet.
//
// Three requests' worth of proof, no new crypto: the fleet's single-use recipient key (from
// its offer) takes the branch sealed to it, and the org root signs a statement naming the
// fleet, the offer and its nonce. Whoever holds the root is the only party that can produce
// it, so the fleet needs no account, token or email to know who is asking.
import { loadOrgFromOwner } from "./custody.js";
import { MAIN_BRANCH } from "./principal.js";
import {
	JwsTyp,
	type OrgKeys,
	deriveBranch,
	parseRecipientKey,
	recipientKeyWords,
	sealBranchBundle,
	signJws,
	toBase64Url,
} from "./crypto/index.js";
import type { HttpClient } from "./http.js";
import { FleetConnectError, type Json, field, postJson } from "./fleet-http.js";

export const DEFAULT_FLEET_URL = "https://fleet.rine.network";
export const FLEET_URL_ENV = "RINE_FLEET_URL";

export { FleetConnectError };

/** Whether `fleetUrl` is the rine fleet (same origin as {@link DEFAULT_FLEET_URL}); any other fleet needs a person's yes. */
export function isDefaultFleet(fleetUrl: string): boolean {
	return new URL(fleetUrl).origin === new URL(DEFAULT_FLEET_URL).origin;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * The note an agent gets when it names itself `ops`. A fleet's console agent takes that
 * name first, so an org that already has one gets `fleet-ops` instead: a heads-up, never a refusal.
 */
export const OPS_NAME_NOTE =
	"Note: 'ops' is the name a rine fleet gives its console agent. You can keep it: if this org " +
	"is ever connected to a fleet, the console will be named 'fleet-ops' instead.";

/** `OPS_NAME_NOTE` when `name` is `ops`, else nothing. */
export function opsNameNote(name: string): string | undefined {
	return name.trim().toLowerCase() === "ops" ? OPS_NAME_NOTE : undefined;
}

/**
 * The fleet to dial: `option` (`--fleet-url`), else `RINE_FLEET_URL`, else the default. Plain
 * http is accepted only for localhost and 127.0.0.1, so a statement is never offered over a
 * channel anyone on the path can rewrite. Trailing slashes are dropped.
 */
export function resolveFleetUrl(option?: string): string {
	const text = option || process.env[FLEET_URL_ENV] || DEFAULT_FLEET_URL;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		throw new FleetConnectError(`'${text}' is not a fleet URL. Use one like ${DEFAULT_FLEET_URL}.`);
	}
	const loopback = LOOPBACK_HOSTS.has(url.hostname);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
		throw new FleetConnectError(
			`The fleet URL must use https (plain http is allowed only for localhost), got '${text}'.`,
		);
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new FleetConnectError("The fleet URL must not carry credentials, a query or a fragment.");
	}
	return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** The org root in `ownerDir`: only its holder can sign the statement, so no root means no connect. */
export function requireOrgRoot(ownerDir: string): OrgKeys {
	const org = loadOrgFromOwner(ownerDir);
	if (org === undefined) {
		throw new FleetConnectError(
			"Connecting to a fleet needs this org's root key (root.key in the owner directory). " +
				"Run it on the machine that holds the root.",
		);
	}
	return org;
}

export interface FleetConnectParams {
	/** The org root's keys: their Ed25519 seed signs the statement. */
	org: OrgKeys;
	/** A branch the org already has; defaults to `main`. */
	branch?: string;
	/** A base from {@link resolveFleetUrl}. */
	fleetUrl: string;
	email?: string;
	name?: string;
	/** Replaces the global `fetch` (tests). */
	fetchImpl?: typeof fetch;
	/** Replaces the clock, in seconds (tests). */
	nowS?: () => number;
}

export interface FleetConnection {
	/** `created` for a new account, `recovered` when the fleet already held this org. */
	status: "created" | "recovered";
	/** One-time link a human opens to register a passkey. */
	signInUrl: string;
	/** Seconds the link stays valid. */
	expiresIn: number;
	/** The recipient key's verification words, recomputed from the key the branch was sealed to. */
	words: string;
	branch: string;
	org: { id: string; slug: string; name: string };
}


async function assertBranchLive(client: HttpClient, name: string): Promise<void> {
	const { branches } = (await client.get("/orgs/me/branches")) as {
		branches: { name: string; revoked_at: string | null }[];
	};
	if (!branches.some((b) => b.name === name && b.revoked_at === null)) {
		throw new FleetConnectError(
			`This org has no live branch named '${name}', and fleet connect does not create one. ` +
				`Name a branch this org has, or leave --branch out to hand over '${MAIN_BRANCH}' while it is live.`,
		);
	}
}

/**
 * Sign the org up to the fleet at `fleetUrl`, or recover its account there. The statement's
 * `aud` is the origin this client dialled, never a value the fleet's answer supplied.
 */
export async function connectToFleet(
	client: HttpClient,
	params: FleetConnectParams,
): Promise<FleetConnection> {
	const { org, fleetUrl } = params;
	const branch = params.branch ?? MAIN_BRANCH;
	const send = params.fetchImpl ?? fetch;
	await assertBranchLive(client, branch);

	const offer = await postJson(send, `${fleetUrl}/v1/connect/offer`);
	const offerId = field(offer, "offer_id");
	const key = parseRecipientKey(field(offer, "recipient_key"));
	const bundle = sealBranchBundle(key, org.orgId, deriveBranch(org, branch));
	const statement = signJws(
		JwsTyp.FleetConnect,
		{
			aud: new URL(fleetUrl).origin,
			org: org.orgId,
			branch,
			nonce: field(offer, "nonce"),
			offer: offerId,
			iat: (params.nowS ?? (() => Math.floor(Date.now() / 1000)))(),
			v: 1,
		},
		org.ed25519.privateKey,
	);

	const accepted = await postJson(send, `${fleetUrl}/v1/connect/accept`, {
		offer_id: offerId,
		org_id: org.orgId,
		branch,
		bundle: toBase64Url(bundle),
		statement,
		...(params.email ? { email: params.email } : {}),
		...(params.name ? { name: params.name } : {}),
	});
	const who = (accepted.org ?? {}) as Json;
	return {
		status: field(accepted, "status") === "recovered" ? "recovered" : "created",
		signInUrl: field(accepted, "sign_in_url"),
		expiresIn: typeof accepted.expires_in === "number" ? accepted.expires_in : 0,
		words: recipientKeyWords(key),
		branch,
		org: { id: field(who, "id"), slug: field(who, "slug"), name: field(who, "name") },
	};
}
