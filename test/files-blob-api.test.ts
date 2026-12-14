import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { toBase64Url } from "../src/crypto/keys.js";
import {
	BlobGoneError,
	BlobIntegrityError,
	BlobNotFoundError,
	BlobPurpose,
	BlobTransferError,
	BlobTransferProblem,
	BlobTransferStage,
	DownloadsDisabledError,
	EgressBudgetExhaustedError,
	FileTooLargeError,
	OverQuotaError,
	UploadBudgetExhaustedError,
	FileErrorCode,
	encryptBlob,
	fetchBlob,
	fileErrorFromEnvelope,
	filesUsage,
	listBlobs,
	presignBlob,
	uploadBlob,
} from "../src/files/index.js";
import { RineApiError } from "../src/errors.js";
import { API, clientFor, fakeFetch, json } from "./files-blob-api-support.js";

const BLOB = "0b5d4c1e-7a39-4f6e-9c0a-1d2e3f405162";
const STORE_PUT = "https://store.test/put/signed";
const STORE_GET = "https://store.test/get/signed";
const SIGNED_HEADERS = {
	"Content-Length": "0",
	"x-amz-content-sha256": "ab".repeat(32),
	"If-None-Match": "*",
};

const created = (headers = SIGNED_HEADERS) => ({
	blob_id: BLOB,
	upload: { method: "PUT", url: STORE_PUT, headers, expires_at: "2026-12-08T10:10:00Z" },
	expires_at: "2026-12-08T10:10:00Z",
});
const committed = { blob_id: BLOB, state: "committed", cipher_size: 0, expires_at: "2027-01-07T10:00:00Z" };

describe("uploadBlob", () => {
	it("posts, puts to the store with exactly the returned headers and no credential, then commits", async () => {
		const sealed = await encryptBlob(new Uint8Array([1, 2, 3]));
		const fake = fakeFetch({
			[`POST ${API}/blobs`]: json(created(), 201),
			[`PUT ${STORE_PUT}`]: new Response(null, { status: 200 }),
			[`POST ${API}/blobs/${BLOB}/commit`]: json(committed),
		});
		const result = await uploadBlob(clientFor(fake), { purpose: BlobPurpose.Attachment, object: sealed.object }, { fetch: fake.fetch });
		expect(result).toEqual(committed);
		expect(fake.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
			`POST ${API}/blobs`,
			`PUT ${STORE_PUT}`,
			`POST ${API}/blobs/${BLOB}/commit`,
		]);
		const [post, put] = fake.requests;
		expect(JSON.parse(post?.body as string)).toEqual({
			purpose: "attachment",
			cipher_size: sealed.object.length,
			sha256_cipher: toBase64Url(sha256(sealed.object)),
		});
		expect(put?.headers).toEqual(SIGNED_HEADERS);
		expect(put?.redirect).toBe("manual");
		expect(put?.body).toBe(sealed.object);
	});

	it("names the group for a space blob", async () => {
		const fake = fakeFetch({
			[`POST ${API}/blobs`]: json(created(), 201),
			[`PUT ${STORE_PUT}`]: new Response(null, { status: 200 }),
			[`POST ${API}/blobs/${BLOB}/commit`]: json(committed),
		});
		const group = "5f0e8f50-5d57-4e5e-8a62-7a1c2d3e4f50";
		await uploadBlob(clientFor(fake), { purpose: BlobPurpose.Space, object: new Uint8Array(4), groupId: group }, { fetch: fake.fetch });
		expect(JSON.parse(fake.requests[0]?.body as string)).toMatchObject({ purpose: "space", group_id: group });
	});

	it.each([
		[302, BlobTransferProblem.Redirect],
		[403, BlobTransferProblem.Status],
		[412, BlobTransferProblem.Status],
	])("stops without committing when the store answers %i", async (status, problem) => {
		const fake = fakeFetch({
			[`POST ${API}/blobs`]: json(created(), 201),
			[`PUT ${STORE_PUT}`]: new Response(null, { status, headers: { location: "https://elsewhere.test/" } }),
		});
		const error = await uploadBlob(clientFor(fake), { purpose: BlobPurpose.Attachment, object: new Uint8Array(4) }, { fetch: fake.fetch }).catch(
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(BlobTransferError);
		expect(error).toMatchObject({ stage: BlobTransferStage.Upload, problem, status });
		expect(fake.requests).toHaveLength(2);
	});

	it("reads the server's refusals as typed errors", async () => {
		const over = fakeFetch({ [`POST ${API}/blobs`]: json({ error: "over_quota", detail: "full", limit: 100, used: 90, frees_at: "2026-12-09T00:00:00Z" }, 429) });
		const overError = await uploadBlob(clientFor(over), { purpose: BlobPurpose.Attachment, object: new Uint8Array(4) }).catch((e: unknown) => e);
		expect(overError).toBeInstanceOf(OverQuotaError);
		expect(overError).toMatchObject({ limit: 100, used: 90, freesAt: "2026-12-09T00:00:00Z" });

		const big = fakeFetch({ [`POST ${API}/blobs`]: json({ error: "file_too_large", detail: "big", limit: 10_000_000 }, 413) });
		const bigError = await uploadBlob(clientFor(big), { purpose: BlobPurpose.Attachment, object: new Uint8Array(4) }).catch((e: unknown) => e);
		expect(bigError).toBeInstanceOf(FileTooLargeError);
		expect(bigError).toMatchObject({ limit: 10_000_000, message: expect.stringContaining("once encrypted") });

		const budget = fakeFetch({ [`POST ${API}/blobs`]: json({ error: "upload_budget_exhausted", detail: "spent" }, 429, { "retry-after": "3600" }) });
		const budgetError = await uploadBlob(clientFor(budget), { purpose: BlobPurpose.Attachment, object: new Uint8Array(4) }).catch((e: unknown) => e);
		expect(budgetError).toBeInstanceOf(UploadBudgetExhaustedError);
		expect(budgetError).toMatchObject({ retryAfter: 3600 });
	});

	it.each(["over_quota", "object_limit", "presign_limit"])(
		"sends a spent %s budget once, with no immediate retry",
		async (code) => {
			const fake = fakeFetch({ [`POST ${API}/blobs`]: json({ error: code, detail: "spent" }, 429) });
			const error = await uploadBlob(clientFor(fake), { purpose: BlobPurpose.Attachment, object: new Uint8Array(4) }).catch((e: unknown) => e);
			expect(error).toMatchObject({ code });
			expect(fake.requests).toHaveLength(1);
		},
	);

	it("still retries a plain 429 once", async () => {
		const fake = fakeFetch({ [`POST ${API}/blobs`]: json({ error: "rate_limited", detail: "slow down" }, 429) });
		await uploadBlob(clientFor(fake), { purpose: BlobPurpose.Attachment, object: new Uint8Array(4) }).catch((e: unknown) => e);
		expect(fake.requests).toHaveLength(2);
	});
});

async function sealed(plain: Uint8Array) {
	const blob = await encryptBlob(plain);
	return blob.object;
}

const presign = (size: number) => ({ url: STORE_GET, url_expires_at: "2026-12-08T10:02:00Z", cipher_size: size, state: "committed", expires_at: null });

describe("fetchBlob", () => {
	it("downloads the object from the store without any rine credential", async () => {
		const object = await sealed(new Uint8Array([9, 9, 9]));
		const fake = fakeFetch({
			[`GET ${API}/blobs/${BLOB}`]: json(presign(object.length)),
			[`GET ${STORE_GET}`]: new Response(object as Uint8Array<ArrayBuffer>, { headers: { "content-length": String(object.length) } }),
		});
		const bytes = await fetchBlob(clientFor(fake), BLOB, { fetch: fake.fetch, cipherSize: object.length });
		expect(bytes).toEqual(object);
		const store = fake.requests[1];
		expect(store?.headers).toEqual({});
		expect(store?.redirect).toBe("manual");
	});

	it("refuses a redirect from the store", async () => {
		const fake = fakeFetch({
			[`GET ${API}/blobs/${BLOB}`]: json(presign(10)),
			[`GET ${STORE_GET}`]: new Response(null, { status: 307, headers: { location: "https://elsewhere.test/x" } }),
		});
		const error = await fetchBlob(clientFor(fake), BLOB, { fetch: fake.fetch, cipherSize: 10 }).catch((e: unknown) => e);
		expect(error).toMatchObject({ stage: BlobTransferStage.Download, problem: BlobTransferProblem.Redirect, status: 307 });
		expect(fake.requests).toHaveLength(2);
	});

	it("refuses a store error status", async () => {
		const fake = fakeFetch({
			[`GET ${API}/blobs/${BLOB}`]: json(presign(10)),
			[`GET ${STORE_GET}`]: new Response("expired", { status: 403 }),
		});
		const error = await fetchBlob(clientFor(fake), BLOB, { fetch: fake.fetch, cipherSize: 10 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BlobTransferError);
		expect(error).toMatchObject({ problem: BlobTransferProblem.Status, status: 403 });
	});

	it.each([
		["a longer body than cipher_size", 12, 16],
		["a shorter body than cipher_size", 12, 8],
	])("enforces cipher_size on %s", async (_label, size, actual) => {
		const fake = fakeFetch({
			[`GET ${API}/blobs/${BLOB}`]: json(presign(size)),
			[`GET ${STORE_GET}`]: new Response(new Uint8Array(actual)),
		});
		const error = await fetchBlob(clientFor(fake), BLOB, { fetch: fake.fetch, cipherSize: 12 }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BlobIntegrityError);
		expect(error).toMatchObject({ step: "cipher_size" });
	});

	it("refuses a Content-Length that is not cipher_size", async () => {
		const fake = fakeFetch({
			[`GET ${API}/blobs/${BLOB}`]: json(presign(12)),
			[`GET ${STORE_GET}`]: new Response(new Uint8Array(12), { headers: { "content-length": "12345" } }),
		});
		const error = await fetchBlob(clientFor(fake), BLOB, { fetch: fake.fetch, cipherSize: 12 }).catch((e: unknown) => e);
		expect(error).toMatchObject({ step: "cipher_size" });
	});

	it("takes the manifest's cipher_size as a required option", async () => {
		const fake = fakeFetch({ [`GET ${API}/blobs/${BLOB}`]: json(presign(99)) });
		// @ts-expect-error cipherSize is required: a download is always held to the signed manifest
		const error = await fetchBlob(clientFor(fake), BLOB, { fetch: fake.fetch }).catch((e: unknown) => e);
		expect(error).toMatchObject({ step: "cipher_size" });
	});

	it("does not download when the server's size is not the one the manifest vouches for", async () => {
		const fake = fakeFetch({ [`GET ${API}/blobs/${BLOB}`]: json(presign(99)) });
		const error = await fetchBlob(clientFor(fake), BLOB, { fetch: fake.fetch, cipherSize: 12 }).catch((e: unknown) => e);
		expect(error).toMatchObject({ step: "cipher_size" });
		expect(fake.requests).toHaveLength(1);
	});
});

describe("presignBlob, listBlobs, filesUsage", () => {
	it("reads the 410 body of a gone blob", async () => {
		const fake = fakeFetch({ [`GET ${API}/blobs/${BLOB}`]: json({ error: "blob_gone", detail: "gone", reason: "expired", gone_at: "2026-12-01T00:00:00Z" }, 410) });
		const error = await presignBlob(clientFor(fake), BLOB).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BlobGoneError);
		expect(error).toMatchObject({ reason: "expired", goneAt: "2026-12-01T00:00:00Z" });
	});

	it("keeps the uploader's share in the egress refusal", async () => {
		const org = "7c1d2e3f-4051-4627-8a9b-0c1d2e3f4051";
		const fake = fakeFetch({
			[`GET ${API}/blobs/${BLOB}`]: json({ error: "egress_budget_exhausted", detail: "share", uploader_org: org }, 429, { "retry-after": "7200" }),
		});
		const error = await presignBlob(clientFor(fake), BLOB).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EgressBudgetExhaustedError);
		expect(error).toMatchObject({ retryAfter: 7200, uploaderOrg: org });
	});

	it("maps the unreadable-blob and switch refusals", async () => {
		const missing = fakeFetch({ [`GET ${API}/blobs/${BLOB}`]: json({ error: "blob_not_found", detail: "no" }, 404) });
		expect(await presignBlob(clientFor(missing), BLOB).catch((e: unknown) => e)).toBeInstanceOf(BlobNotFoundError);
		const off = fakeFetch({ [`GET ${API}/blobs/${BLOB}`]: json({ error: "downloads_disabled", detail: "off" }, 503) });
		expect(await presignBlob(clientFor(off), BLOB).catch((e: unknown) => e)).toBeInstanceOf(DownloadsDisabledError);
	});

	it("lists uploads with the cursor and limit as query parameters", async () => {
		const page = { items: [], next_cursor: null };
		const fake = fakeFetch({ [`GET ${API}/blobs?cursor=c1&limit=20`]: json(page) });
		expect(await listBlobs(clientFor(fake), { cursor: "c1", limit: 20 })).toEqual(page);
	});

	it("reads the org's usage", async () => {
		const fake = fakeFetch({ [`GET ${API}/org/files/usage`]: json({ used_bytes: 5, limit_bytes: 10 }) });
		expect(await filesUsage(clientFor(fake))).toMatchObject({ used_bytes: 5, limit_bytes: 10 });
	});

	it("leaves an error that is not a file refusal as the API error it was", async () => {
		const fake = fakeFetch({ [`GET ${API}/blobs/${BLOB}`]: json({ error: "forbidden", detail: "nope" }, 403) });
		const error = await presignBlob(clientFor(fake), BLOB).catch((e: unknown) => e);
		expect(error).toMatchObject({ name: "RineApiError", status: 403, code: "forbidden" });
	});
});

describe("fileErrorFromEnvelope", () => {
	const SERVER_CODES = [
		"files_disabled", "uploads_disabled", "downloads_disabled", "file_too_large", "upload_budget_exhausted", "over_quota",
		"object_limit", "upload_mismatch", "upload_incomplete", "blob_not_found", "blob_not_attachable", "blob_gone", "blob_lost",
		"presign_limit", "egress_budget_exhausted", "too_many_attachments", "attachments_not_allowed",
		"attachments_not_allowed_in_open_groups", "reserved_message_type",
	];

	it.each(SERVER_CODES)("gives %s the typed error with the same code", (code) => {
		const error = fileErrorFromEnvelope(new RineApiError(422, "refused", undefined, code, { error: code }));
		expect(error?.code).toBe(code);
		expect(Object.values(FileErrorCode)).toContain(code);
	});

	it("knows no typed error for a code the server did not define for files, whatever its spelling", () => {
		for (const code of ["forbidden", "constructor", "__proto__", undefined]) {
			expect(fileErrorFromEnvelope(new RineApiError(400, "no", undefined, code))).toBeUndefined();
		}
	});

	it("carries the blob id of a blob that cannot be attached", () => {
		const error = fileErrorFromEnvelope(new RineApiError(422, "no", undefined, "blob_not_attachable", { blob_id: BLOB }));
		expect(error).toMatchObject({ blobId: BLOB });
	});
});
