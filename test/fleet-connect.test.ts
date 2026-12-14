import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	JwsTyp,
	deriveBranch,
	deriveOrg,
	fromBase64Url,
	openHybrid,
	signJws,
	toBase64Url,
	verifyJws,
} from "../src/crypto/index.js";
import { RECIPIENT_KEY_BYTES, parseRecipientKey, recipientKeyWords } from "../src/crypto/recipient-key.js";
import {
	DEFAULT_FLEET_URL,
	FleetConnectError,
	OPS_NAME_NOTE,
	connectToFleet,
	opsNameNote,
	requireOrgRoot,
	resolveFleetUrl,
} from "../src/fleet-connect.js";
import type { HttpClient } from "../src/http.js";
import { saveRoot } from "../src/owner.js";
import { generateEncryptionKeyPair, generatePqKeyPair } from "./helpers/keys.js";

const org = deriveOrg(new Uint8Array(32).fill(5));
const FLEET = "https://fleet.example.test";
const NOW_S = 1_800_000_000;
const OFFER_ID = "11111111-2222-4333-8444-555555555555";
const NONCE = toBase64Url(new Uint8Array(32).fill(9));

const VECTOR = JSON.parse(
	readFileSync(
		new URL("../../rine-sdk/tests/fixtures/fleet_connect_statement_vector.json", import.meta.url),
		"utf-8",
	),
) as { root_hex: string; claims: Record<string, string | number>; statement: string };

/** The paths and field names both sides share; fleet/tests/test_connect_wire.py pins the routes to it. */
const WIRE = JSON.parse(
	readFileSync(new URL("../../rine-sdk/tests/fixtures/fleet_connect_wire.json", import.meta.url), "utf-8"),
) as {
	offer: { path: string; response: string[] };
	accept: {
		path: string;
		request: string[];
		request_optional: string[];
		response: string[];
		response_org: string[];
	};
};

/** `keys` as an object whose values come from `values`; a key the fixture names and `values` lacks is undefined. */
const shaped = (keys: string[], values: Record<string, unknown>) =>
	Object.fromEntries(keys.map((k) => [k, values[k]]));

function branchList(...branches: { name: string; revoked_at: string | null }[]) {
	return { get: vi.fn(async () => ({ branches })) } as unknown as HttpClient;
}

const liveMain = () => branchList({ name: "main", revoked_at: null });

/** A fleet that mints a real recipient key and records what it is sent. */
function fakeFleet(accepted: Record<string, unknown> = {}) {
	const x = generateEncryptionKeyPair();
	const pq = generatePqKeyPair();
	const raw = new Uint8Array(RECIPIENT_KEY_BYTES);
	raw.set(x.publicKey, 0);
	raw.set(pq.publicKey, 32);
	const seen: { url: string; init?: RequestInit }[] = [];
	const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		seen.push({ url, init });
		if (url.endsWith(WIRE.offer.path)) {
			return Response.json({
				...shaped(WIRE.offer.response, {
					offer_id: OFFER_ID,
					recipient_key: toBase64Url(raw),
					nonce: NONCE,
				}),
				words: "not the words",
				expires_at: "2026-12-09T00:00:00Z",
			});
		}
		if (!url.endsWith(WIRE.accept.path)) return new Response("not a fleet route", { status: 404 });
		return Response.json(
			{
				...shaped(WIRE.accept.response, {
					status: "created",
					sign_in_url: `${FLEET}/dashboard/signin#token`,
					expires_in: 86400,
					org: shaped(WIRE.accept.response_org, { id: org.orgId, slug: "acme", name: "Acme" }),
				}),
				...accepted,
			},
			{ status: 201 },
		);
	}) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
	const acceptBody = () => JSON.parse(String(seen[1]?.init?.body)) as Record<string, string>;
	return { x, pq, raw, fetchImpl, seen, acceptBody };
}

describe("resolveFleetUrl", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("defaults to the production fleet", () => {
		vi.stubEnv("RINE_FLEET_URL", "");
		expect(resolveFleetUrl()).toBe(DEFAULT_FLEET_URL);
	});

	it("reads RINE_FLEET_URL, and an explicit option wins over it", () => {
		vi.stubEnv("RINE_FLEET_URL", "https://env.example.test");
		expect(resolveFleetUrl()).toBe("https://env.example.test");
		expect(resolveFleetUrl("https://opt.example.test")).toBe("https://opt.example.test");
	});

	it("drops trailing slashes and keeps a path prefix", () => {
		expect(resolveFleetUrl("https://fleet.example.test///")).toBe(FLEET);
		expect(resolveFleetUrl("https://example.test/fleet/")).toBe("https://example.test/fleet");
	});

	it.each(["http://localhost:8080", "http://127.0.0.1:7001"])("allows plain http for %s", (url) => {
		expect(resolveFleetUrl(url)).toBe(url);
	});

	it.each([
		"http://fleet.example.test",
		"http://localhost.example.test",
		"ftp://localhost",
		"not a url",
		"https://user:pw@fleet.example.test",
		"https://fleet.example.test/?x=1",
	])("refuses %s", (url) => {
		expect(() => resolveFleetUrl(url)).toThrow(FleetConnectError);
	});
});

describe("connectToFleet", () => {
	it("signs a statement the org root verifies, naming the dialled origin, offer and nonce", async () => {
		const fleet = fakeFleet();

		const result = await connectToFleet(liveMain(), {
			org,
			fleetUrl: FLEET,
			fetchImpl: fleet.fetchImpl,
			nowS: () => NOW_S,
		});

		const body = fleet.acceptBody();
		const claims = verifyJws(body.statement as string, org.ed25519.publicKey, JwsTyp.FleetConnect);
		expect(claims).toEqual({
			aud: FLEET,
			org: org.orgId,
			branch: "main",
			nonce: NONCE,
			offer: OFFER_ID,
			iat: NOW_S,
			v: 1,
		});
		expect(body.offer_id).toBe(OFFER_ID);
		expect(result).toEqual({
			status: "created",
			signInUrl: `${FLEET}/dashboard/signin#token`,
			expiresIn: 86400,
			words: recipientKeyWords(parseRecipientKey(toBase64Url(fleet.raw))),
			branch: "main",
			org: { id: org.orgId, slug: "acme", name: "Acme" },
		});
	});

	it("takes aud from the URL it dialled, with a path prefix reduced to its origin", async () => {
		const fleet = fakeFleet();

		await connectToFleet(liveMain(), {
			org,
			fleetUrl: "https://example.test/fleet",
			fetchImpl: fleet.fetchImpl,
		});

		const claims = verifyJws(fleet.acceptBody().statement as string, org.ed25519.publicKey, JwsTyp.FleetConnect);
		expect(claims.aud).toBe("https://example.test");
		expect(fleet.seen.map((call) => call.url)).toEqual([
			"https://example.test/fleet/v1/connect/offer",
			"https://example.test/fleet/v1/connect/accept",
		]);
	});

	it("ignores an audience the offer response tries to supply", async () => {
		const fleet = fakeFleet();
		const lying = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const res = await fleet.fetchImpl(input, init);
			if (!String(input).endsWith("/offer")) return res;
			return Response.json({ ...(await res.json()), audience: "https://evil.example.test", aud: "https://evil.example.test" });
		}) as unknown as typeof fetch;

		await connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl: lying });

		const claims = verifyJws(fleet.acceptBody().statement as string, org.ed25519.publicKey, JwsTyp.FleetConnect);
		expect(claims.aud).toBe(FLEET);
	});

	it("seals the branch to the offer's key, opening only for that org and branch", async () => {
		const fleet = fakeFleet();

		await connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl: fleet.fetchImpl });

		const sealed = fromBase64Url(fleet.acceptBody().bundle as string);
		const branch = deriveBranch(org, "main");
		const opened = openHybrid(fleet.x.privateKey, fleet.pq.privateKey, sealed, {
			kind: "BranchBundle",
			orgId: org.orgId,
			branch: "main",
		});
		expect(JSON.parse(new TextDecoder().decode(opened))).toEqual({
			org_id: org.orgId,
			branch: "main",
			read: toBase64Url(branch.bRead),
			sign: toBase64Url(branch.bSign),
			v: 1,
		});
	});

	it("sends email and name only when given, and reports a recovery", async () => {
		const plain = fakeFleet();
		await connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl: plain.fetchImpl });
		expect(plain.acceptBody()).not.toHaveProperty("email");

		const named = fakeFleet({ status: "recovered" });
		const result = await connectToFleet(liveMain(), {
			org,
			fleetUrl: FLEET,
			email: "a@example.test",
			name: "Ada",
			fetchImpl: named.fetchImpl,
		});
		expect(named.acceptBody()).toMatchObject({ email: "a@example.test", name: "Ada" });
		expect(result.status).toBe("recovered");
	});

	it("refuses redirects, so another host cannot answer for the one dialled", async () => {
		const fleet = fakeFleet();

		await connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl: fleet.fetchImpl });

		expect(fleet.seen.every((call) => call.init?.redirect === "error")).toBe(true);
	});

	it("dials the shared paths and sends exactly the shared request keys", async () => {
		const send = async (extra: { email?: string; name?: string }) => {
			const fleet = fakeFleet();
			await connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl: fleet.fetchImpl, ...extra });
			return fleet;
		};

		const bare = await send({});
		expect(bare.seen.map((c) => c.url)).toEqual([`${FLEET}${WIRE.offer.path}`, `${FLEET}${WIRE.accept.path}`]);
		expect(Object.keys(bare.acceptBody()).sort()).toEqual([...WIRE.accept.request].sort());

		const full = await send({ email: "a@example.org", name: "Ada" });
		expect(Object.keys(full.acceptBody()).sort()).toEqual(
			[...WIRE.accept.request, ...WIRE.accept.request_optional].sort(),
		);
	});

	it("says plainly when the branch does not exist or is revoked, before any fleet request", async () => {
		const fleet = fakeFleet();
		const client = branchList({ name: "main", revoked_at: null }, { name: "old", revoked_at: "2026-01-01T00:00:00Z" });

		for (const branch of ["nope", "old"]) {
			await expect(
				connectToFleet(client, { org, branch, fleetUrl: FLEET, fetchImpl: fleet.fetchImpl }),
			).rejects.toThrow(`no live branch named '${branch}'`);
		}
		expect(fleet.fetchImpl).not.toHaveBeenCalled();
	});

	it("does not promise that main exists when it is revoked", async () => {
		const client = branchList({ name: "main", revoked_at: "2026-01-01T00:00:00Z" });

		await expect(
			connectToFleet(client, { org, fleetUrl: FLEET, fetchImpl: fakeFleet().fetchImpl }),
		).rejects.toThrow(/leave --branch out to hand over 'main' while it is live/i);
	});

	it("surfaces the fleet's own sentence when it refuses", async () => {
		const fetchImpl = vi.fn(async () =>
			Response.json({ detail: "That offer has expired. Run `rine fleet connect` again.", code: "offer_expired" }, { status: 410 }),
		) as unknown as typeof fetch;

		await expect(connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl })).rejects.toThrow(
			"That offer has expired",
		);
	});

	it("keeps the refusal code and the sentence when the fleet holds another branch", async () => {
		const detail =
			"The fleet holds branch main; run rine fleet connect --branch main, or disconnect in the dashboard (Settings) first and then connect with the new branch.";
		const fetchImpl = vi.fn(async () =>
			Response.json({ detail, code: "branch_not_held" }, { status: 409 }),
		) as unknown as typeof fetch;

		const refused = await connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl }).catch((e) => e);

		expect(refused).toMatchObject({ status: 409, code: "branch_not_held" });
		expect(refused.detail).toContain(detail);
	});

	it("names the URL when the fleet cannot be reached", async () => {
		const fetchImpl = vi.fn(async () => {
			throw new TypeError("fetch failed");
		}) as unknown as typeof fetch;

		await expect(connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl })).rejects.toThrow(
			`Could not reach the fleet at ${FLEET}/v1/connect/offer`,
		);
	});

	it("refuses an answer that lacks the sign-in link", async () => {
		const fleet = fakeFleet({ sign_in_url: "" });

		await expect(
			connectToFleet(liveMain(), { org, fleetUrl: FLEET, fetchImpl: fleet.fetchImpl }),
		).rejects.toThrow("no 'sign_in_url'");
	});
});

describe("the statement across implementations", () => {
	it("is byte-for-byte the one the Python verifier fixture holds", () => {
		const root = Uint8Array.from(Buffer.from(VECTOR.root_hex, "hex"));
		const signer = deriveOrg(root);

		expect(signJws(JwsTyp.FleetConnect, VECTOR.claims, signer.ed25519.privateKey)).toBe(VECTOR.statement);
	});
});

describe("opsNameNote", () => {
	it("answers for the name ops in any case, and for nothing else", () => {
		expect(opsNameNote("ops")).toBe(OPS_NAME_NOTE);
		expect(opsNameNote(" Ops ")).toBe(OPS_NAME_NOTE);
		expect(opsNameNote("fleet-ops")).toBeUndefined();
		expect(opsNameNote("operator")).toBeUndefined();
	});
});

describe("requireOrgRoot", () => {
	it("derives the org from root.key, and says where the root must be when there is none", () => {
		const dir = mkdtempSync(join(tmpdir(), "fleet-root-"));
		expect(() => requireOrgRoot(dir)).toThrow("needs this org's root key");

		saveRoot(dir, new Uint8Array(32).fill(5));

		expect(requireOrgRoot(dir).orgId).toBe(org.orgId);
	});
});
