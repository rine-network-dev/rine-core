import { describe, expect, it } from "vitest";
import { fromBase64Url, toBase64Url } from "../src/crypto/keys.js";
import { versionAad } from "../src/spaces/space-aead.js";
import { sealMetaWith, wrapFileKeyWith } from "../src/spaces/space-meta.js";
import {
	type SpaceMeta,
	SpaceMetaMismatchError,
	type VersionSlot,
	openMeta,
	signVersion,
	unwrapFileKey,
	nextLink,
	verifyListing,
} from "../src/spaces/index.js";
import { castList, hexOf, toRow, unhex, vectors } from "./spaces-support.js";

const spaceId = vectors.space_id;
const { entry } = vectors.chain;
const pathKey = unhex(vectors.paths.path_key);
const b64 = (text: string): Uint8Array => fromBase64Url(text);
const castOfKid = (kid: string) => castList.find((agent) => agent.kid === kid)!;

const versionSets = [
	{ name: "chain", versions: vectors.chain.versions },
	{ name: "bad head", versions: vectors.chain.bad_head.versions },
];

describe.each(versionSets)("$name versions", ({ versions }) => {
	it.each(versions.map((version) => [version.n, version] as const))("version %i is rebuilt byte for byte", (_n, version) => {
		const { row } = version;
		const epoch = vectors.epochs[version.key_epoch]!;
		const slot: VersionSlot = { spaceId, pathTag: entry.path_tag, n: version.n, keyEpoch: version.key_epoch };
		const meta = JSON.parse(version.meta_json) as SpaceMeta;

		expect(hexOf(versionAad(spaceId, entry.path_tag, version.n, version.key_epoch))).toBe(version.version_aad);
		const encMeta = sealMetaWith(unhex(epoch.meta_key), unhex(version.meta_nonce), meta, slot);
		expect(toBase64Url(encMeta)).toBe(row.enc_meta);

		if (version.file_key !== null) {
			const wrapped = wrapFileKeyWith(unhex(epoch.wrap_key), unhex(version.wrap_nonce), unhex(version.file_key), slot);
			expect(toBase64Url(wrapped)).toBe(row.wrapped_file_key);
			expect(hexOf(unwrapFileKey(unhex(epoch.wrap_key), wrapped, slot))).toBe(version.file_key);
		}

		const signed = signVersion(castOfKid(version.author_kid).edSeed, {
			spaceId,
			pathTag: row.path_tag,
			n: version.n,
			sha256Cipher: row.sha256_cipher === null ? null : b64(row.sha256_cipher),
			keyCommit: row.key_commit === null ? null : b64(row.key_commit),
			encMetaSha256: b64(row.enc_meta_sha256),
			keyEpoch: version.key_epoch,
			prevVersionHash: row.prev_version_hash === null ? null : b64(row.prev_version_hash),
		});
		expect(hexOf(signed.signingInput)).toBe(version.signing_input);
		expect(toBase64Url(signed.signature)).toBe(row.signature);
		expect(toBase64Url(signed.versionHash)).toBe(row.version_hash);

		expect(openMeta(unhex(epoch.meta_key), pathKey, encMeta, slot)).toEqual(meta);
	});
});

describe("opening a version that does not belong to its slot", () => {
	const [first, second] = vectors.chain.versions;
	const metaKey = unhex(vectors.epochs[0]!.meta_key);
	const slotOf = (n: number): VersionSlot => ({ spaceId, pathTag: entry.path_tag, n, keyEpoch: 0 });

	it("refuses an enc_meta read at another version number", () => {
		const encMeta = b64(first!.row.enc_meta!);
		expect(() => openMeta(metaKey, pathKey, encMeta, slotOf(second!.n))).toThrow(SpaceMetaMismatchError);
	});

	it("refuses a meta path that the entry tag does not name", () => {
		const encMeta = b64(first!.row.enc_meta!);
		expect(() => openMeta(metaKey, pathKey, encMeta, { ...slotOf(first!.n), pathTag: second!.row.enc_meta_sha256 })).toThrow(
			SpaceMetaMismatchError,
		);
	});
});

describe.each(vectors.chain.listings)("listing $id", (listing) => {
	it(`alarms ${listing.expect.alarm ?? "nothing"}`, () => {
		const unknown = new Set(listing.unknown_kids);
		const keyOf = (kid: string) => (unknown.has(kid) ? undefined : castList.find((agent) => agent.kid === kid)?.edPk);
		const verdict = verifyListing({
			spaceId,
			pathTag: entry.path_tag,
			rows: listing.rows.map(toRow),
			keyOf,
			highWater: listing.high_water,
			notices: listing.notices,
		});
		expect(verdict.alarm).toBe(listing.expect.alarm);
		expect(verdict.statuses).toEqual(listing.expect.statuses);
		expect(verdict.currentN).toBe(listing.expect.current_n);
	});
});

describe("where a write or restore chains from", () => {
	const listing = (id: string) => vectors.chain.listings.find((candidate) => candidate.id === id)!;

	it("starts an empty entry at n = 1 with no previous hash", () => {
		expect(nextLink([])).toEqual({ n: 1, prevVersionHash: null });
	});

	it.each(["honest_write_on_bad_signature_head", "restore_over_bad_signature_head"])(
		"takes the forged head as the previous version (%s)",
		(id) => {
			const rows = listing(id).rows.map(toRow);
			const forged = rows.at(-2)!;
			const honest = rows.at(-1)!;
			const link = nextLink(rows.slice(0, -1));
			expect(link.n).toBe(honest.n);
			expect(toBase64Url(link.prevVersionHash!)).toBe(forged.version_hash);
			expect(honest.prev_version_hash).toBe(forged.version_hash);
		},
	);

	it("takes the highest n whatever the row order", () => {
		const rows = listing("all_five_verified").rows.map(toRow).reverse();
		expect(nextLink(rows).n).toBe(6);
	});
});
