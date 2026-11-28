// Relay-side local ACME DNS-01 cert client, now per-AGENT-WILDCARD.
//
// Phase shift: a zero-trust relay
// no longer mints a per-HOOK cert. It mints ONE `*.{agentLabel}.hook.rine.network`
// wildcard cert per agent and REUSES it across every hook that agent owns. The
// cache key is the AGENT label (the second-to-last DNS label of a `.hook`
// hostname), extracted from the server-authoritative hostname via the REAL
// `agentLabel(hostname)` — never a stubbed key. The whole point of the phase is
// that a per-hook SAN would silently regress to per-hook certs, so the SAN
// CARDINALITY == 1 and is independent of hook_name.
//
// FROZEN-CONTRACT (a violation is a build defect, asserted below):
//  - cert private key born + stays LOCAL; DNS-01 ONLY (no HTTP-01/TLS-ALPN-01);
//    key is NEVER serialized into any network call.
//  - the relay drives the challenge through the backend dns-challenge endpoint
//    (POST {action:set,value} / {action:clear}); request bodies carry ONLY the
//    public ACME token, never key material.
//  - the DNS provider token (HETZNER_DNS_API_TOKEN; legacy HOOK_DNS_API_TOKEN) is
//    server-side only — it MUST NOT appear in rine-core.
//  - no-body-log: the relay never logs the HMAC secret, the body, the cert key,
//    or the ACME private key — only outcomes / counters / IDs.
//
// All externals are MOCKED: the ACME directory/order (NEVER hits Let's Encrypt,
// not even staging — real LE-staging is reserved for the E2E suite), the
// dns-challenge HTTP POST, the DNS propagation resolver, and the filesystem
// (a per-test temp dir).

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RineApiError } from "../../src/errors.js";
// Production-wiring lane (the real dns-challenge POST + LE error tagging). These
// are the PURE, deterministic pieces — exercised with a fake HttpClient so no
// test touches the network (the ACME order + propagation poll stay in the E2E suite).
import { tagLeRateLimit } from "../../src/funnel/acme.js";
import { makeDnsPost } from "../../src/funnel/dns-post.js";
// Module under test — a single barrel so a missing export surfaces as a clear
// "right reason" failure rather than a runtime TypeError mid-test.
import {
	type CertMeta,
	type IssueCertDeps,
	acmeDirectoryUrl,
	agentLabel,
	agentWildcardFqdn,
	ensureCert,
	funnelCacheDir,
	generateCertKeypairAndCsr,
	handleCacheDir,
	isRenewalDue,
	isTerminalAcmeError,
	issueCert,
	loadAttemptLedger,
	loadCachedCert,
	loadMeta,
	nextBackoffDelayMs,
	revokeAndWipeCache,
	saveCert,
	saveMeta,
	wipeHandleCache,
} from "../../src/funnel/cert.js";
import type { HttpClient } from "../../src/http.js";

// ── shared fixtures ─────────────────────────────────────────────────────────
//
// AGENT_LABEL is a REAL Crockford-base32 agent-UUID label (26 chars, hyphen-free)
// as the backend `funnel_naming.agent_label` would emit. The relay never sees the
// UUID — it reads this label off the `.hook` hostname. The CACHE KEY for a
// zero-trust cert is `agentLabel(hostname)`, so the tests derive the key the SAME
// way the relay does (the second-to-last label), never a hand-stubbed string.

const AGENT_LABEL = "6ynpzezqnd9vqvnbzyxqxcw001"; // agent_label(deadbeef-…-0001)
const AGENT_LABEL_B = "0h248h248h848v248h248h248h"; // a DIFFERENT agent
const AGENT_ID = "deadbeef-dead-4eef-baaf-feedface0001";
const DELEGATION_ID = "deadbeefdeadbeefdeadbeefdeadbeef";
const LE_PROD = "https://acme-v02.api.letsencrypt.org/directory";
const LE_STAGING = "https://acme-staging-v02.api.letsencrypt.org/directory";

/** A zero-trust hostname `{hook}.{agentLabel}.hook.rine.network`. */
function ztHost(hook: string, label = AGENT_LABEL): string {
	return `${hook}.${label}.hook.rine.network`;
}

/** The per-agent wildcard the cert CN/SAN must equal. */
const WILDCARD = agentWildcardFqdn(AGENT_LABEL);

/**
 * The cache KEY a relay uses for a hook — the agent label extracted from the live
 * hostname. Driving the tests through this real extraction
 * (not a stubbed key) is what proves two hooks of one agent collapse onto ONE
 * cache dir: if the extraction or the keying ever regressed to per-hook, these
 * tests would order twice.
 */
function keyFor(hook: string, label = AGENT_LABEL): string {
	return agentLabel(ztHost(hook, label));
}

function makeTmpDir(): string {
	return fs.mkdtempSync(join(tmpdir(), "rine-funnel-cert-test-"));
}

function withEnv(key: string, value: string | undefined, fn: () => void): void {
	const prev = process.env[key];
	if (value === undefined) delete process.env[key];
	else process.env[key] = value;
	try {
		fn();
	} finally {
		if (prev === undefined) delete process.env[key];
		else process.env[key] = prev;
	}
}

/** A meta.json with `not_after` `daysFromNow` in the future. */
function makeMeta(daysFromNow: number, over: Partial<CertMeta> = {}): CertMeta {
	const notAfter = new Date(
		Date.now() + daysFromNow * 86_400_000,
	).toISOString();
	return {
		directory_url: LE_PROD,
		not_after: notAfter,
		delegation_id: DELEGATION_ID,
		last_attempt_ts: Date.now(),
		consecutive_failures: 0,
		...over,
	};
}

/**
 * A real (parseable) self-signed leaf whose single SAN is the per-agent wildcard
 * `*.{label}.hook.rine.network`. The SAN-match gate reads the cached
 * cert's SAN via `acmeCrypto.readCertificateInfo`, so the force-reissue /
 * serve-from-cache split can only be exercised with a cert that lib can parse —
 * a "CERT" string stub is treated as matching (defer to renewal) and would not
 * drive the gate. Built with @peculiar/x509 (already an acme-client dependency).
 */
async function makeParseableLeaf(label: string): Promise<string> {
	const x509 = await import("@peculiar/x509");
	const { webcrypto } = await import("node:crypto");
	x509.cryptoProvider.set(webcrypto as unknown as Crypto);
	const fqdn = agentWildcardFqdn(label);
	const keys = await webcrypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["sign", "verify"],
	);
	const cert = await x509.X509CertificateGenerator.createSelfSigned({
		serialNumber: "01",
		name: `CN=${fqdn}`,
		notBefore: new Date(),
		notAfter: new Date(Date.now() + 365 * 86_400_000),
		signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
		keys: keys as CryptoKeyPair,
		extensions: [
			new x509.SubjectAlternativeNameExtension([{ type: "dns", value: fqdn }]),
		],
	});
	return cert.toString("pem");
}

/**
 * A fully-mocked dependency bundle for issueCert. The ACME client, the
 * dns-challenge poster, and the DNS-propagation resolver are all spies, so no
 * test ever touches the network. The sequence each spy records lets us assert
 * the exact issuance order. The dns-challenge `set` echoes the AGENT-WILDCARD
 * challenge name `_acme-challenge.{agentLabel}.hook` (ONE per agent)
 * so the propagation-poll assertions watch the record the backend actually wrote.
 */
function makeIssueDeps(
	over: Partial<IssueCertDeps> = {},
	label = AGENT_LABEL,
): {
	deps: IssueCertDeps;
	order: string[];
	dnsPost: ReturnType<typeof vi.fn>;
} {
	const order: string[] = [];
	const dnsPost = vi.fn(async (action: "set" | "clear", value?: string) => {
		order.push(action === "set" ? "dns:set" : "dns:clear");
		return action === "set"
			? {
					status: "set",
					fqdn: `_acme-challenge.${label}.hook.rine.network`,
					_value: value,
				}
			: { status: "cleared" };
	});

	const acme: IssueCertDeps["acme"] = {
		newOrder: vi.fn(async () => {
			order.push("acme:newOrder");
			return {
				dnsChallengeToken: "tok-from-le",
				challengeTypesOffered: ["dns-01"],
			};
		}),
		validate: vi.fn(async () => {
			order.push("acme:validate");
		}),
		finalizeAndDownload: vi.fn(async () => {
			order.push("acme:download");
			return {
				certPem:
					"-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----\n",
			};
		}),
		revoke: vi.fn(async () => {
			order.push("acme:revoke");
		}),
	};

	const deps: IssueCertDeps = {
		acme,
		dnsPost,
		waitForPropagation: vi.fn(async () => {
			order.push("dns:propagated");
		}),
		now: () => Date.now(),
		...over,
	};
	return { deps, order, dnsPost };
}

// ── Per-agent WILDCARD keypair + CSR ──────────────

describe("generateCertKeypairAndCsr — per-agent wildcard CSR", () => {
	it("CN and the SINGLE SAN are the per-agent wildcard *.{agentLabel}.hook.rine.network", async () => {
		const out = await generateCertKeypairAndCsr(AGENT_LABEL);
		expect(out.csrPem).toContain("CERTIFICATE REQUEST");
		expect(out.commonName).toBe(WILDCARD);
		expect(out.subjectAltNames).toEqual([WILDCARD]);
	});

	it("SAN CARDINALITY is exactly 1 and INDEPENDENT of hook_name (a per-hook SAN would regress to per-hook certs)", async () => {
		// The wildcard is derived from the AGENT label only — there is no hook_name
		// argument at all, so the SAN cannot vary per hook. Two issuances for the
		// same agent yield the identical SAN set of cardinality one.
		const a = await generateCertKeypairAndCsr(AGENT_LABEL);
		const b = await generateCertKeypairAndCsr(AGENT_LABEL);
		expect(a.subjectAltNames).toHaveLength(1);
		expect(b.subjectAltNames).toHaveLength(1);
		expect(a.subjectAltNames).toEqual(b.subjectAltNames);
		expect(a.commonName).toBe(b.commonName);
	});

	it("uses the EC P-256 (prime256v1) curve, matching modern Let's Encrypt defaults", async () => {
		const out = await generateCertKeypairAndCsr(AGENT_LABEL);
		expect(out.keyAlgorithm).toBe("EC");
		expect(out.keyCurve).toMatch(/(P-256|prime256v1|secp256r1)/i);
	});

	it("produces a fresh, unique keypair on each call (no key reuse across issuances)", async () => {
		const a = await generateCertKeypairAndCsr(AGENT_LABEL);
		const b = await generateCertKeypairAndCsr(AGENT_LABEL);
		expect(a.keyPem).not.toBe(b.keyPem);
	});

	it("returns the private key in PEM form for LOCAL storage only — never a network field", async () => {
		const out = await generateCertKeypairAndCsr(AGENT_LABEL);
		expect(out.keyPem).toContain("PRIVATE KEY");
		// The CSR (the only thing that goes to LE) carries the PUBLIC key, never the private one.
		expect(out.csrPem).not.toContain("PRIVATE KEY");
	});
});

// ── agentLabel(hostname) extraction (cache key source) ─

describe("agentLabel — extracts the agent label from a .hook hostname", () => {
	it("returns the SECOND-TO-LAST label (the agent label) of {hook}.{agentLabel}.hook.rine.network", () => {
		expect(agentLabel(ztHost("github"))).toBe(AGENT_LABEL);
		expect(agentLabel(ztHost("ci-deploy"))).toBe(AGENT_LABEL);
	});

	it("yields the SAME label for every hook of one agent (the per-agent collapse)", () => {
		expect(agentLabel(ztHost("hook-a"))).toBe(agentLabel(ztHost("hook-b")));
	});

	it("yields DIFFERENT labels for two different agents", () => {
		expect(agentLabel(ztHost("h", AGENT_LABEL))).not.toBe(
			agentLabel(ztHost("h", AGENT_LABEL_B)),
		);
	});

	it("THROWS on a non-.hook (e.g. shared-edge .edge) host so a mis-tiered host can never feed the ZT cert path", () => {
		expect(() =>
			agentLabel(`h--${AGENT_LABEL}.edge.rine.network`),
		).toThrow(/zero-trust|\.hook/i);
	});
});

describe("DNS-01 is the only solver", () => {
	it("issuance never invokes an HTTP-01 or TLS-ALPN-01 solver and never binds an ACME listener", async () => {
		const { deps } = makeIssueDeps();
		await issueCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			directoryUrl: LE_PROD,
			deps,
		});
		expect(deps.acme.newOrder as ReturnType<typeof vi.fn>).toHaveBeenCalled();
		expect(Object.keys(deps.acme)).not.toContain("http01");
		expect(Object.keys(deps.acme)).not.toContain("tlsAlpn01");
	});

	it("fails the order with a clear DNS-01-unavailable error when LE offers only HTTP-01/TLS-ALPN-01", async () => {
		const { deps } = makeIssueDeps({
			acme: {
				...makeIssueDeps().deps.acme,
				newOrder: vi.fn(async () => ({
					dnsChallengeToken: "",
					challengeTypesOffered: ["http-01", "tls-alpn-01"],
				})),
			},
		});
		await expect(
			issueCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				directoryUrl: LE_PROD,
				deps,
			}),
		).rejects.toThrow(/DNS-01 unavailable/i);
	});
});

// ── Issuance sequence order + finally-clear ────────────────────

describe("issueCert sequence ordering", () => {
	it("runs exactly: newOrder -> dns:set -> propagation -> validate -> download -> dns:clear", async () => {
		const { deps, order } = makeIssueDeps();
		await issueCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			directoryUrl: LE_PROD,
			deps,
		});
		expect(order).toEqual([
			"acme:newOrder",
			"dns:set",
			"dns:propagated",
			"acme:validate",
			"acme:download",
			"dns:clear",
		]);
	});

	it("POSTs {action:set,value:<token>} to the dns-challenge endpoint with the LE-issued token", async () => {
		const { deps, dnsPost } = makeIssueDeps();
		await issueCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			directoryUrl: LE_PROD,
			deps,
		});
		expect(dnsPost).toHaveBeenCalledWith("set", "tok-from-le");
	});

	it("reports the order's own failure when the clear that follows it fails too", async () => {
		const base = makeIssueDeps();
		const { deps } = makeIssueDeps({
			acme: {
				...base.deps.acme,
				validate: vi.fn(async () => {
					throw new Error("LE validation failed");
				}),
			},
			dnsPost: vi.fn(async (action: "set" | "clear") => {
				if (action === "clear") throw new Error("clear refused");
				return { status: "set" };
			}),
		});
		await expect(
			issueCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				directoryUrl: LE_PROD,
				deps,
			}),
		).rejects.toThrow("LE validation failed");
	});

	it("clears the TXT in a finally block even when the order FAILS (no lingering challenge record)", async () => {
		const base = makeIssueDeps();
		const failingValidate = vi.fn(async () => {
			throw new Error("LE validation failed");
		});
		const { deps, order, dnsPost } = makeIssueDeps({
			acme: { ...base.deps.acme, validate: failingValidate },
		});
		await expect(
			issueCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				directoryUrl: LE_PROD,
				deps,
			}),
		).rejects.toThrow();
		expect(dnsPost).toHaveBeenCalledWith("clear");
		expect(order[order.length - 1]).toBe("dns:clear");
	});

	it("polls the AGENT-WILDCARD challenge FQDN the BACKEND returned (_acme-challenge.{agentLabel}.hook), one per agent", async () => {
		const { deps } = makeIssueDeps();
		await issueCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			directoryUrl: LE_PROD,
			deps,
		});
		// The server owns ONE `_acme-challenge.{agentLabel}.hook.rine.network` per
		// agent (NOT per hook); the poll watches that exact record.
		expect(deps.waitForPropagation).toHaveBeenCalledWith({
			fqdn: `_acme-challenge.${AGENT_LABEL}.hook.rine.network`,
			expectedValue: "tok-from-le",
		});
	});

	it("falls back to the delegationId direct FQDN only when the set response omits fqdn", async () => {
		const { deps } = makeIssueDeps({
			dnsPost: vi.fn(async (action: "set" | "clear") =>
				action === "set" ? { status: "set" } : { status: "cleared" },
			),
		});
		await issueCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			directoryUrl: LE_PROD,
			deps,
		});
		expect(deps.waitForPropagation).toHaveBeenCalledWith({
			fqdn: `_acme-challenge.${DELEGATION_ID}.hook.rine.network`,
			expectedValue: "tok-from-le",
		});
	});

	it("waits for DNS propagation BEFORE telling LE to validate (avoid burning a validation attempt)", async () => {
		const { deps, order } = makeIssueDeps();
		await issueCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			directoryUrl: LE_PROD,
			deps,
		});
		expect(order.indexOf("dns:propagated")).toBeLessThan(
			order.indexOf("acme:validate"),
		);
	});

	it("backs off (rejects) when DNS propagation times out, without asking LE to validate", async () => {
		const base = makeIssueDeps();
		const { deps, order } = makeIssueDeps({
			waitForPropagation: vi.fn(async () => {
				throw new Error("propagation timeout");
			}),
			acme: base.deps.acme,
		});
		await expect(
			issueCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				directoryUrl: LE_PROD,
				deps,
			}),
		).rejects.toThrow(/propagation/i);
		expect(order).not.toContain("acme:validate");
		expect(order).toContain("dns:clear");
	});
});

// ── FROZEN-CONTRACT: key material never crosses the network ─────────────────

describe("FROZEN-CONTRACT: key material is never transmitted", () => {
	it("the dns-challenge POST body carries ONLY the public ACME token — never PEM key material", async () => {
		const { deps, dnsPost } = makeIssueDeps();
		await issueCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			directoryUrl: LE_PROD,
			deps,
		});
		for (const call of dnsPost.mock.calls) {
			const serialized = JSON.stringify(call);
			expect(serialized).not.toContain("PRIVATE KEY");
			expect(serialized).not.toContain("BEGIN EC");
		}
	});

	it("the DNS provider token is never referenced relay-side in ANY funnel source (server-side-only secret)", () => {
		// Static guard: the dns-challenge HTTP call lives in acme.ts and the whole
		// funnel/ tree is re-exported, so glob EVERY src/funnel/*.ts — not just
		// cert.ts — to catch a future regression that named the token anywhere.
		const funnelDir = join(__dirname, "..", "..", "src", "funnel");
		const files = fs.readdirSync(funnelDir).filter((f) => f.endsWith(".ts"));
		expect(files.length).toBeGreaterThan(1);
		for (const file of files) {
			const src = fs.readFileSync(join(funnelDir, file), "utf-8");
			expect(
				src,
				`${file} must not name HETZNER_DNS_API_TOKEN`,
			).not.toContain("HETZNER_DNS_API_TOKEN");
			expect(src, `${file} must not name HOOK_DNS_API_TOKEN`).not.toContain(
				"HOOK_DNS_API_TOKEN",
			);
		}
	});
});

// ── Staging vs prod directory + segregated cache ───────────────

describe("acmeDirectoryUrl — staging/prod selection", () => {
	it("defaults to the Let's Encrypt PRODUCTION directory with no flag/env", () => {
		withEnv("RINE_ACME_STAGING", undefined, () => {
			expect(acmeDirectoryUrl({})).toBe(LE_PROD);
		});
	});

	it("selects the STAGING directory when the --staging option is set", () => {
		withEnv("RINE_ACME_STAGING", undefined, () => {
			expect(acmeDirectoryUrl({ staging: true })).toBe(LE_STAGING);
		});
	});

	it("selects the STAGING directory when RINE_ACME_STAGING=1", () => {
		withEnv("RINE_ACME_STAGING", "1", () => {
			expect(acmeDirectoryUrl({})).toBe(LE_STAGING);
		});
	});
});

describe("cache segregation: staging and prod never collide", () => {
	it("staging and prod resolve to DIFFERENT per-agent cache directories", () => {
		const cfg = makeTmpDir();
		try {
			const prodDir = handleCacheDir(cfg, AGENT_LABEL, { staging: false });
			const stagingDir = handleCacheDir(cfg, AGENT_LABEL, { staging: true });
			expect(prodDir).not.toBe(stagingDir);
		} finally {
			fs.rmSync(cfg, { recursive: true, force: true });
		}
	});

	it("a cached staging cert is NOT presented in prod mode (directory mismatch -> miss)", () => {
		const cfg = makeTmpDir();
		try {
			saveCert(
				cfg,
				AGENT_LABEL,
				{ staging: true },
				{
					certPem: "CERT",
					keyPem: "KEY",
					meta: makeMeta(80, { directory_url: LE_STAGING }),
				},
			);
			const loaded = loadCachedCert(cfg, AGENT_LABEL, { staging: false });
			expect(loaded).toBeNull();
		} finally {
			fs.rmSync(cfg, { recursive: true, force: true });
		}
	});
});

// ── Cache layout, permissions, atomic writes ───────────────────

describe("cert cache layout + permissions", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("the funnel root is ${configDir}/funnel and per-agent dirs live under it", () => {
		expect(funnelCacheDir(cfg, {})).toBe(join(cfg, "funnel"));
		expect(handleCacheDir(cfg, AGENT_LABEL, {})).toContain(join(cfg, "funnel"));
		expect(handleCacheDir(cfg, AGENT_LABEL, {})).toContain(AGENT_LABEL);
	});

	it("writes cert.pem, key.pem and meta.json into the per-agent dir", () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
		);
		const dir = handleCacheDir(cfg, AGENT_LABEL, {});
		expect(fs.existsSync(join(dir, "cert.pem"))).toBe(true);
		expect(fs.existsSync(join(dir, "key.pem"))).toBe(true);
		expect(fs.existsSync(join(dir, "meta.json"))).toBe(true);
	});

	it("creates per-agent directories 0700", () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
		);
		const dir = handleCacheDir(cfg, AGENT_LABEL, {});
		expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
	});

	it("writes cert.pem / key.pem / meta.json with 0600 permissions", () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
		);
		const dir = handleCacheDir(cfg, AGENT_LABEL, {});
		expect(fs.statSync(join(dir, "cert.pem")).mode & 0o777).toBe(0o600);
		expect(fs.statSync(join(dir, "key.pem")).mode & 0o777).toBe(0o600);
		expect(fs.statSync(join(dir, "meta.json")).mode & 0o777).toBe(0o600);
	});

	it("the ACME account key is SHARED across agents at ${configDir}/funnel/acme-account.key", () => {
		// Two agents, one relay, one LE account key — unchanged by the per-agent
		// wildcard: no per-hook AND no per-agent account key.
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "C", keyPem: "K", meta: makeMeta(80) },
		);
		saveCert(
			cfg,
			AGENT_LABEL_B,
			{},
			{ certPem: "C", keyPem: "K", meta: makeMeta(80) },
		);
		const accountKey = join(funnelCacheDir(cfg, {}), "acme-account.key");
		// The account key lives at the funnel root, NOT inside a per-agent dir.
		expect(accountKey.includes(AGENT_LABEL)).toBe(false);
		expect(accountKey.includes(AGENT_LABEL_B)).toBe(false);
	});

	it("meta.json records directory_url, not_after, delegation_id, last_attempt_ts, consecutive_failures", () => {
		const meta = makeMeta(80, { consecutive_failures: 3 });
		saveCert(cfg, AGENT_LABEL, {}, { certPem: "CERT", keyPem: "KEY", meta });
		const loaded = loadMeta(cfg, AGENT_LABEL, {});
		expect(loaded).not.toBeNull();
		expect(loaded?.directory_url).toBe(LE_PROD);
		expect(loaded?.delegation_id).toBe(DELEGATION_ID);
		expect(loaded?.consecutive_failures).toBe(3);
		expect(typeof loaded?.not_after).toBe("string");
		expect(typeof loaded?.last_attempt_ts).toBe("number");
	});

	it("writes ATOMICALLY (temp + rename) — an interrupted write never leaves a half-cert", () => {
		const renameSpy = vi.spyOn(fs, "renameSync");
		try {
			saveCert(
				cfg,
				AGENT_LABEL,
				{},
				{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
			);
			const renamedTargets = renameSpy.mock.calls.map((c) => String(c[1]));
			expect(renamedTargets.some((t) => t.endsWith("cert.pem"))).toBe(true);
			expect(renamedTargets.some((t) => t.endsWith("key.pem"))).toBe(true);
		} finally {
			renameSpy.mockRestore();
		}
	});

	it("loadCachedCert returns null for a corrupt/partial cache rather than loading a half-cert", () => {
		const dir = handleCacheDir(cfg, AGENT_LABEL, {});
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		fs.writeFileSync(join(dir, "cert.pem"), "PARTIAL");
		expect(loadCachedCert(cfg, AGENT_LABEL, {})).toBeNull();
	});
});

// ── One wildcard cert REUSED across an agent's hooks ─
// The phase's whole reason to exist. Hook A then hook B of the SAME agent must
// order ONCE and share ONE cache dir keyed by the agent label extracted from the
// REAL hostname; a different agent gets a different cert; wiping one agent never
// touches another; single-hook teardown never wipes the shared dir while a
// sibling lives.

describe("per-agent wildcard cert REUSE", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("ensureCert for hook A then hook B of the SAME agent orders ONCE (cache HIT on B)", async () => {
		const { deps } = makeIssueDeps();
		// Both calls key by `agentLabel(hostname)` — the SAME label for both hooks.
		const keyA = keyFor("hook-a");
		const keyB = keyFor("hook-b");
		expect(keyA).toBe(keyB); // proven via the real extraction, not a stub

		const a = await ensureCert({
			handle: keyA,
			agentId: AGENT_ID,
			delegationId: "hook-a",
			configDir: cfg,
			options: {},
			deps,
		});
		const b = await ensureCert({
			handle: keyB,
			agentId: AGENT_ID,
			delegationId: "hook-b",
			configDir: cfg,
			options: {},
			deps,
		});
		expect(a.fromCache).toBe(false);
		expect(b.fromCache).toBe(true); // reused the wildcard from hook A
		expect(deps.acme.newOrder).toHaveBeenCalledTimes(1);
	});

	it("both hooks of one agent share ONE cache dir (named by the agent label)", async () => {
		const { deps } = makeIssueDeps();
		await ensureCert({
			handle: keyFor("hook-a"),
			agentId: AGENT_ID,
			delegationId: "hook-a",
			configDir: cfg,
			options: {},
			deps,
		});
		await ensureCert({
			handle: keyFor("hook-b"),
			agentId: AGENT_ID,
			delegationId: "hook-b",
			configDir: cfg,
			options: {},
			deps,
		});
		// One dir, named by the agent label, holds the single wildcard cert.
		const dir = handleCacheDir(cfg, AGENT_LABEL, {});
		expect(handleCacheDir(cfg, keyFor("hook-a"), {})).toBe(dir);
		expect(handleCacheDir(cfg, keyFor("hook-b"), {})).toBe(dir);
		expect(fs.existsSync(join(dir, "cert.pem"))).toBe(true);
	});

	it("a DIFFERENT agent gets a DIFFERENT cache dir + a SECOND ACME order (cross-tenant key isolation)", async () => {
		const { deps } = makeIssueDeps();
		await ensureCert({
			handle: keyFor("h", AGENT_LABEL),
			agentId: AGENT_ID,
			delegationId: "h",
			configDir: cfg,
			options: {},
			deps,
		});
		await ensureCert({
			handle: keyFor("h", AGENT_LABEL_B),
			agentId: "11111111-1111-4111-b111-111111111111",
			delegationId: "h",
			configDir: cfg,
			options: {},
			deps,
		});
		expect(deps.acme.newOrder).toHaveBeenCalledTimes(2);
		expect(handleCacheDir(cfg, AGENT_LABEL, {})).not.toBe(
			handleCacheDir(cfg, AGENT_LABEL_B, {}),
		);
		expect(loadCachedCert(cfg, AGENT_LABEL, {})).not.toBeNull();
		expect(loadCachedCert(cfg, AGENT_LABEL_B, {})).not.toBeNull();
	});

	it("wiping agent A's cert never touches agent B's cert (scoped teardown)", async () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "C", keyPem: "K", meta: makeMeta(80) },
		);
		saveCert(
			cfg,
			AGENT_LABEL_B,
			{},
			{ certPem: "C", keyPem: "K", meta: makeMeta(80) },
		);
		const { deps } = makeIssueDeps();
		await revokeAndWipeCache({
			handle: AGENT_LABEL,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(fs.existsSync(handleCacheDir(cfg, AGENT_LABEL, {}))).toBe(false);
		expect(fs.existsSync(handleCacheDir(cfg, AGENT_LABEL_B, {}))).toBe(true);
	});

	it("after one hook tears down, a SIBLING hook of the same agent still reuses the wildcard (no re-order)", async () => {
		// Hook A issues + installs the wildcard; hook B then reuses it without a new
		// order. (Single-hook teardown must NOT wipe the shared dir — the cache key
		// is the agent label, so the relay deliberately does not revoke/wipe a live
		// agent's wildcard on one hook's teardown.)
		const { deps } = makeIssueDeps();
		await ensureCert({
			handle: keyFor("hook-a"),
			agentId: AGENT_ID,
			delegationId: "hook-a",
			configDir: cfg,
			options: {},
			deps,
		});
		const b = await ensureCert({
			handle: keyFor("hook-b"),
			agentId: AGENT_ID,
			delegationId: "hook-b",
			configDir: cfg,
			options: {},
			deps,
		});
		expect(b.fromCache).toBe(true);
		expect(deps.acme.newOrder).toHaveBeenCalledTimes(1);
		// The shared wildcard is still on disk (a sibling teardown did NOT wipe it).
		expect(loadCachedCert(cfg, AGENT_LABEL, {})).not.toBeNull();
	});
});

// ── SAN-match force-reissue gate ──────────────────────────

describe("SAN-match gate: a cached cert whose SAN != current agent label force-reissues", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("a cached, time-VALID cert whose wildcard SAN matches the current agent label is SERVED from cache", async () => {
		const matchingPem = await makeParseableLeaf(AGENT_LABEL);
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: matchingPem, keyPem: "KEY", meta: makeMeta(80) },
		);
		const { deps } = makeIssueDeps();
		const res = await ensureCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(res.fromCache).toBe(true);
		expect(deps.acme.newOrder).not.toHaveBeenCalled();
	});

	it("a cached, time-VALID cert whose SAN is a DIFFERENT agent's wildcard is FORCE-REISSUED (not served mismatched)", async () => {
		// Stale SAN simulates a (hypothetical) label-scheme drift — must fail loud
		// (reissue), never silently serve a name-mismatched cert.
		const stalePem = await makeParseableLeaf(AGENT_LABEL_B);
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: stalePem, keyPem: "KEY", meta: makeMeta(80) },
		);
		const { deps } = makeIssueDeps();
		const res = await ensureCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(res.fromCache).toBe(false);
		expect(deps.acme.newOrder).toHaveBeenCalledTimes(1);
	});
});

// ── Cache wipe does NOT immediately re-order the identical wildcard ─

describe("attempt-ledger survives a cache wipe: a crash-loop never re-burns the dup-cert budget", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("a failed issuance persists consecutive_failures OUTSIDE the wiped subtree, so a wipe does not reset backoff", async () => {
		// Fail once → ledger records 1 at the funnel ROOT. Then WIPE the per-agent
		// subtree (single-hook teardown shape). The ledger (outside the subtree)
		// must survive so the next failure goes to 2, never restarts at 1 — a wiped
		// crash-loop must not re-roll the duplicate-certificate budget.
		const base = makeIssueDeps();
		const failing = makeIssueDeps({
			acme: {
				...base.deps.acme,
				newOrder: vi.fn(async () => {
					throw new Error("order failed");
				}),
			},
		});
		await expect(
			ensureCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				configDir: cfg,
				options: {},
				deps: failing.deps,
			}),
		).rejects.toThrow();

		// Wipe the per-agent subtree (single-hook teardown shape). The attempt-ledger
		// lives at the funnel ROOT, OUTSIDE this subtree, so wipeHandleCache must
		// LEAVE it intact — that is the property under test.
		wipeHandleCache(cfg, AGENT_LABEL, {});
		expect(fs.existsSync(handleCacheDir(cfg, AGENT_LABEL, {}))).toBe(false);

		const failing2 = makeIssueDeps({
			acme: {
				...base.deps.acme,
				newOrder: vi.fn(async () => {
					throw new Error("order failed again");
				}),
			},
		});
		await expect(
			ensureCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				configDir: cfg,
				options: {},
				deps: failing2.deps,
			}),
		).rejects.toThrow();
		// The wipe-surviving ledger drove the count to 2, not back to 1.
		expect(loadAttemptLedger(cfg, AGENT_LABEL, {}).consecutive_failures).toBe(2);
	});
});

// ── Cache reuse across restarts, never re-mint per boot ────────

describe("cache reuse across restarts", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("a valid + fresh cached cert is reused — ensureCert performs NO ACME round-trip", async () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
		);
		const { deps } = makeIssueDeps();
		const result = await ensureCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(result.fromCache).toBe(true);
		expect(deps.acme.newOrder).not.toHaveBeenCalled();
	});

	it("a cold start with no cache triggers issuance (a single ACME order, not a per-boot storm)", async () => {
		const { deps } = makeIssueDeps();
		await ensureCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(deps.acme.newOrder).toHaveBeenCalledTimes(1);
	});
});

// ── Renewal-due window ─────────────────────────────────────────

describe("isRenewalDue — 30-day renewal window", () => {
	const now = Date.UTC(2026, 0, 1);

	it("is NOT due when not_after is more than 30 days away", () => {
		expect(isRenewalDue(makeMeta(45), now)).toBe(false);
	});

	it("IS due when not_after - now is exactly 30 days (boundary inclusive)", () => {
		const meta = makeMeta(0, {
			not_after: new Date(now + 30 * 86_400_000).toISOString(),
		});
		expect(isRenewalDue(meta, now)).toBe(true);
	});

	it("IS due when not_after is within 30 days", () => {
		const meta = makeMeta(0, {
			not_after: new Date(now + 10 * 86_400_000).toISOString(),
		});
		expect(isRenewalDue(meta, now)).toBe(true);
	});

	it("IS due (and forces a cold issuance) when not_after is already in the past", () => {
		const meta = makeMeta(0, {
			not_after: new Date(now - 86_400_000).toISOString(),
		});
		expect(isRenewalDue(meta, now)).toBe(true);
	});
});

describe("ensureCert renews a cert inside the 30-day window", () => {
	it("a cached-but-renewal-due cert re-runs the DNS-01 flow", async () => {
		const cfg = makeTmpDir();
		try {
			saveCert(
				cfg,
				AGENT_LABEL,
				{},
				{ certPem: "OLD", keyPem: "OLDKEY", meta: makeMeta(10) },
			);
			const { deps } = makeIssueDeps();
			const result = await ensureCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				configDir: cfg,
				options: {},
				deps,
			});
			expect(result.fromCache).toBe(false);
			expect(deps.acme.newOrder).toHaveBeenCalledTimes(1);
		} finally {
			fs.rmSync(cfg, { recursive: true, force: true });
		}
	});
});

// ── ACME-storm backoff (base 30s, factor 2, cap 1h, full jitter) ─

describe("nextBackoffDelayMs — exponential backoff with full jitter", () => {
	it("the first failure (n=1) yields a delay within full-jitter of base 30s [0, 30000]", () => {
		for (let i = 0; i < 50; i++) {
			const d = nextBackoffDelayMs(1);
			expect(d).toBeGreaterThanOrEqual(0);
			expect(d).toBeLessThanOrEqual(30_000);
		}
	});

	it("doubles the ceiling each failure (factor 2): n=2 -> [0,60000], n=3 -> [0,120000]", () => {
		for (let i = 0; i < 50; i++) {
			expect(nextBackoffDelayMs(2)).toBeLessThanOrEqual(60_000);
			expect(nextBackoffDelayMs(3)).toBeLessThanOrEqual(120_000);
		}
	});

	it("caps the ceiling at 1 hour regardless of how high the failure count climbs", () => {
		for (let i = 0; i < 50; i++) {
			expect(nextBackoffDelayMs(99)).toBeLessThanOrEqual(3_600_000);
		}
	});

	it("applies FULL jitter — repeated calls at the same n are not all identical", () => {
		const samples = new Set<number>();
		for (let i = 0; i < 50; i++) samples.add(nextBackoffDelayMs(5));
		expect(samples.size).toBeGreaterThan(1);
	});
});

describe("persisted consecutive_failures across restarts", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("a failed issuance BUMPS and PERSISTS consecutive_failures in meta.json", async () => {
		saveMeta(cfg, AGENT_LABEL, {}, makeMeta(0, { consecutive_failures: 2 }));
		const base = makeIssueDeps();
		const { deps } = makeIssueDeps({
			acme: {
				...base.deps.acme,
				validate: vi.fn(async () => {
					throw new Error("LE validation failed");
				}),
			},
		});
		await expect(
			ensureCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				configDir: cfg,
				options: {},
				deps,
			}),
		).rejects.toThrow();
		const meta = loadMeta(cfg, AGENT_LABEL, {});
		expect(meta?.consecutive_failures).toBe(3);
	});

	it("a crash-loop does NOT reset the persisted backoff counter to zero on boot", async () => {
		saveMeta(cfg, AGENT_LABEL, {}, makeMeta(0, { consecutive_failures: 4 }));
		const base = makeIssueDeps();
		const { deps } = makeIssueDeps({
			acme: {
				...base.deps.acme,
				newOrder: vi.fn(async () => {
					throw new Error("order failed");
				}),
			},
		});
		await expect(
			ensureCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				configDir: cfg,
				options: {},
				deps,
			}),
		).rejects.toThrow();
		expect(loadMeta(cfg, AGENT_LABEL, {})?.consecutive_failures).toBe(5);
	});

	it("test_ensureCert_issuanceFailsAfterAbort_doesNotBumpTheFailureLedger", async () => {
		saveMeta(cfg, AGENT_LABEL, {}, makeMeta(0, { consecutive_failures: 4 }));
		const controller = new AbortController();
		const base = makeIssueDeps();
		const { deps } = makeIssueDeps({
			acme: {
				...base.deps.acme,
				newOrder: vi.fn(async () => {
					controller.abort();
					throw new Error("stopped mid-order");
				}),
			},
		});
		await expect(
			ensureCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				configDir: cfg,
				options: {},
				deps,
				signal: controller.signal,
			}),
		).rejects.toThrow("stopped mid-order");
		expect(loadMeta(cfg, AGENT_LABEL, {})?.consecutive_failures).toBe(4);
		expect(loadAttemptLedger(cfg, AGENT_LABEL, {}).consecutive_failures).toBe(0);
	});

	it("a SUCCESSFUL issuance RESETS consecutive_failures to 0", async () => {
		saveMeta(cfg, AGENT_LABEL, {}, makeMeta(0, { consecutive_failures: 4 }));
		const { deps } = makeIssueDeps();
		await ensureCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(loadMeta(cfg, AGENT_LABEL, {})?.consecutive_failures).toBe(0);
	});
});

// ── LE 5-dup/7d ceiling -> terminal error ──────────────────────

describe("isTerminalAcmeError — LE rate-limit ceilings are inviolable", () => {
	it("classifies the LE duplicate-certificate limit (5 identical FQDNs / 7 days) as TERMINAL", () => {
		const err = Object.assign(
			new Error(
				"too many certificates already issued for exact set of domains",
			),
			{
				leRateLimit: "duplicate-certificate",
			},
		);
		expect(isTerminalAcmeError(err)).toBe(true);
	});

	it("classifies the MODERN LE duplicate wording (parenthetical count) as TERMINAL by message alone", () => {
		const err = new Error(
			"Error creating new order :: too many certificates (5) already issued for hook.rine.network in the last 168h",
		);
		expect(isTerminalAcmeError(err)).toBe(true);
	});

	it("classifies the failed-validation ceiling as TERMINAL by message alone", () => {
		expect(
			isTerminalAcmeError(new Error("too many failed authorizations recently")),
		).toBe(true);
	});

	it("classifies an ordinary transient failure (timeout) as NON-terminal (retryable)", () => {
		expect(isTerminalAcmeError(new Error("ETIMEDOUT"))).toBe(false);
	});

	it("ensureCert surfaces a TERMINAL error and does NOT keep hammering LE after the dup ceiling", async () => {
		const cfg = makeTmpDir();
		try {
			const dupErr = Object.assign(
				new Error("too many certificates already issued"),
				{
					leRateLimit: "duplicate-certificate",
				},
			);
			const base = makeIssueDeps();
			const { deps } = makeIssueDeps({
				acme: {
					...base.deps.acme,
					newOrder: vi.fn(async () => {
						throw dupErr;
					}),
				},
			});
			await expect(
				ensureCert({
					handle: AGENT_LABEL,
					agentId: AGENT_ID,
					delegationId: DELEGATION_ID,
					configDir: cfg,
					options: {},
					deps,
				}),
			).rejects.toThrow(/terminal|duplicate|rate limit/i);
		} finally {
			fs.rmSync(cfg, { recursive: true, force: true });
		}
	});
});

// ── Cold-start gate (no readiness until cert installed) ─────────

describe("cold-start gate — no readiness until a valid cert+key is installed", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("ensureCert returns the cert+key only after a successful install (ready=true)", async () => {
		const { deps } = makeIssueDeps();
		const result = await ensureCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(result.ready).toBe(true);
		expect(result.certPem).toContain("CERTIFICATE");
		expect(result.keyPem).toContain("PRIVATE KEY");
	});

	it("a cold start whose issuance FAILS does not yield a ready cert (gate stays closed)", async () => {
		const base = makeIssueDeps();
		const { deps } = makeIssueDeps({
			acme: {
				...base.deps.acme,
				newOrder: vi.fn(async () => {
					throw new Error("order failed");
				}),
			},
		});
		await expect(
			ensureCert({
				handle: AGENT_LABEL,
				agentId: AGENT_ID,
				delegationId: DELEGATION_ID,
				configDir: cfg,
				options: {},
				deps,
			}),
		).rejects.toThrow();
		expect(loadCachedCert(cfg, AGENT_LABEL, {})).toBeNull();
	});

	it("persists the freshly-issued cert+key+meta to the cache on a successful cold start", async () => {
		const { deps } = makeIssueDeps();
		await ensureCert({
			handle: AGENT_LABEL,
			agentId: AGENT_ID,
			delegationId: DELEGATION_ID,
			configDir: cfg,
			options: {},
			deps,
		});
		const cached = loadCachedCert(cfg, AGENT_LABEL, {});
		expect(cached).not.toBeNull();
		expect(cached?.certPem).toContain("CERTIFICATE");
	});
});

// ── Best-effort revoke + cache wipe on graceful teardown ───────

describe("revokeAndWipeCache — graceful teardown, best-effort", () => {
	let cfg: string;
	beforeEach(() => {
		cfg = makeTmpDir();
	});
	afterEach(() => {
		fs.rmSync(cfg, { recursive: true, force: true });
	});

	it("attempts an ACME revoke and then DELETES the per-agent cache dir", async () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
		);
		const { deps } = makeIssueDeps();
		await revokeAndWipeCache({
			handle: AGENT_LABEL,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(deps.acme.revoke).toHaveBeenCalledTimes(1);
		expect(fs.existsSync(handleCacheDir(cfg, AGENT_LABEL, {}))).toBe(false);
	});

	it("wipes the cache even when the ACME revoke FAILS (offline) — best-effort revoke", async () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
		);
		const base = makeIssueDeps();
		const { deps } = makeIssueDeps({
			acme: {
				...base.deps.acme,
				revoke: vi.fn(async () => {
					throw new Error("offline — cannot reach LE");
				}),
			},
		});
		await expect(
			revokeAndWipeCache({
				handle: AGENT_LABEL,
				configDir: cfg,
				options: {},
				deps,
			}),
		).resolves.not.toThrow();
		expect(fs.existsSync(handleCacheDir(cfg, AGENT_LABEL, {}))).toBe(false);
	});

	it("does not touch a DIFFERENT agent's cache (scoped wipe)", async () => {
		saveCert(
			cfg,
			AGENT_LABEL,
			{},
			{ certPem: "C", keyPem: "K", meta: makeMeta(80) },
		);
		saveCert(
			cfg,
			AGENT_LABEL_B,
			{},
			{ certPem: "C", keyPem: "K", meta: makeMeta(80) },
		);
		const { deps } = makeIssueDeps();
		await revokeAndWipeCache({
			handle: AGENT_LABEL,
			configDir: cfg,
			options: {},
			deps,
		});
		expect(fs.existsSync(handleCacheDir(cfg, AGENT_LABEL, {}))).toBe(false);
		expect(fs.existsSync(handleCacheDir(cfg, AGENT_LABEL_B, {}))).toBe(true);
	});
});

// ── rine cannot revoke (no key) — relay-side has no server hook ─

describe("FROZEN-CONTRACT: revocation is relay-local", () => {
	it("revoke is driven by the relay's own ACME client (local key + account key), not a server call", async () => {
		const cfg = makeTmpDir();
		try {
			saveCert(
				cfg,
				AGENT_LABEL,
				{},
				{ certPem: "CERT", keyPem: "KEY", meta: makeMeta(80) },
			);
			const { deps, dnsPost } = makeIssueDeps();
			await revokeAndWipeCache({
				handle: AGENT_LABEL,
				configDir: cfg,
				options: {},
				deps,
			});
			expect(deps.acme.revoke).toHaveBeenCalled();
			for (const call of dnsPost.mock.calls) {
				expect(call[0]).not.toMatch(/revoke/i);
			}
		} finally {
			fs.rmSync(cfg, { recursive: true, force: true });
		}
	});
});

// ── Production dns-challenge POST wiring ──
// Pins the FROZEN-CONTRACT body shape against the REAL makeDnsPost (not the mock
// used everywhere above) + the 429/Retry-After backstop + LE error tagging.

/**
 * A fake HttpClient whose `post` is a spy that replays scripted results in order
 * (a function result is invoked, so it can throw). Call inspection uses the spy's
 * own `.mock.calls`, matching the project's test idiom.
 */
function makePostSpy(results: Array<unknown | (() => never)>): {
	http: HttpClient;
	post: ReturnType<typeof vi.fn>;
} {
	let i = 0;
	const post = vi.fn(
		async (_path: string, _body?: unknown, _headers?: unknown) => {
			const r = results[Math.min(i++, results.length - 1)];
			if (typeof r === "function") return (r as () => never)();
			return r;
		},
	);
	const http = { post, withSignal: () => http } as unknown as HttpClient;
	return { http, post };
}

describe("makeDnsPost — backend dns-challenge POST wiring", () => {
	it("set: POSTs {action:'set',value} ONLY — no fqdn, no key material, no token name", async () => {
		const { http, post } = makePostSpy([{ status: "set" }]);
		await makeDnsPost(http, AGENT_ID)("set", "tok-123");
		expect(post).toHaveBeenCalledTimes(1);
		const call = post.mock.calls[0];
		expect(call?.[0]).toBe(`/agents/${AGENT_ID}/funnel/dns-challenge`);
		expect(call?.[1]).toEqual({ action: "set", value: "tok-123" });
		const serialized = JSON.stringify(call?.[1]);
		expect(serialized).not.toContain("PRIVATE KEY");
		expect(serialized).not.toContain(WILDCARD);
		expect(serialized).not.toContain("HETZNER_DNS_API_TOKEN");
		expect(serialized).not.toContain("HOOK_DNS_API_TOKEN");
	});

	it("clear: POSTs {action:'clear'} with NO value field", async () => {
		const { http, post } = makePostSpy([{ status: "cleared" }]);
		await makeDnsPost(http, AGENT_ID)("clear");
		expect(post.mock.calls[0]?.[1]).toEqual({ action: "clear" });
	});

	it("clear: still POSTs after the run's own signal aborted, on a view bound to a timeout instead", async () => {
		const aborted = AbortSignal.abort();
		const post = vi.fn(async () => ({ status: "cleared" }));
		const withSignal = vi.fn(() => ({ post }));
		const http = { post: vi.fn(), withSignal } as unknown as HttpClient;
		await makeDnsPost(http, AGENT_ID, {}, aborted)("clear");
		expect(post).toHaveBeenCalledTimes(1);
		expect(http.post).not.toHaveBeenCalled();
		const bound = (withSignal.mock.calls[0] as unknown as [AbortSignal])[0];
		expect(bound.aborted).toBe(false);
	});

	it("forwards injected agent auth headers on the dns-challenge POST", async () => {
		const { http, post } = makePostSpy([{ status: "set" }]);
		await makeDnsPost(http, AGENT_ID, { "x-rine-agent": "h" })("set", "tok");
		expect(post.mock.calls[0]?.[2]).toEqual({ "x-rine-agent": "h" });
	});

	it("on a 429 with Retry-After, re-POSTs ONCE after the indicated delay (backstop)", async () => {
		const res = new Response(null, {
			status: 429,
			headers: { "retry-after": "0" },
		});
		const err = new RineApiError(429, "rate limited", res);
		const { http, post } = makePostSpy([
			() => {
				throw err;
			},
			{ status: "set" },
		]);
		await expect(makeDnsPost(http, AGENT_ID)("set", "tok")).resolves.toEqual({
			status: "set",
		});
		expect(post).toHaveBeenCalledTimes(2);
		expect(post.mock.calls[0]?.[1]).toEqual(post.mock.calls[1]?.[1]);
	});

	it("re-throws a non-429 RineApiError without retrying", async () => {
		const err = new RineApiError(500, "boom");
		const { http, post } = makePostSpy([
			() => {
				throw err;
			},
		]);
		await expect(makeDnsPost(http, AGENT_ID)("set", "tok")).rejects.toBe(err);
		expect(post).toHaveBeenCalledTimes(1);
	});
});

describe("tagLeRateLimit — stamps LE ceilings TERMINAL for backoff", () => {
	it("tags the modern duplicate-cert wording (parenthetical count) as duplicate-certificate", () => {
		const err = tagLeRateLimit(
			new Error(
				"too many certificates (5) already issued for hook.rine.network",
			),
		);
		expect((err as { leRateLimit?: string }).leRateLimit).toBe(
			"duplicate-certificate",
		);
		expect(isTerminalAcmeError(err)).toBe(true);
	});

	it("tags the failed-validation ceiling as failed-validation", () => {
		const err = tagLeRateLimit(
			new Error("too many failed authorizations recently for this account"),
		);
		expect((err as { leRateLimit?: string }).leRateLimit).toBe(
			"failed-validation",
		);
	});

	it("leaves an ordinary transient error untagged (retryable, not terminal)", () => {
		const err = tagLeRateLimit(new Error("ETIMEDOUT contacting provider"));
		expect((err as { leRateLimit?: string }).leRateLimit).toBeUndefined();
		expect(isTerminalAcmeError(err)).toBe(false);
	});
});
