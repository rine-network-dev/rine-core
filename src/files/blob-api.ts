// The blob routes, and the two legs that go straight to the object store. The store is a third
// party: its requests carry no rine credential, follow no redirect, and are held to the sizes
// the signed manifest and the server's answer promise.
import { sha256 } from "@noble/hashes/sha2.js";
import { concat } from "../crypto/bytes.js";
import { toBase64Url } from "../crypto/keys.js";
import { BlobIntegrityError } from "../errors-files-reader.js";
import type { HttpClient } from "../http.js";
import {
	BlobTransferError,
	BlobTransferProblem,
	BlobTransferStage,
	withFileErrors,
} from "./blob-errors.js";
import type {
	BlobCommitted,
	BlobCreated,
	BlobPage,
	BlobPresign,
	BlobPurpose,
	BlobUploadRequest,
	FilesUsage,
	ListBlobsOptions,
} from "./blob-types.js";

export interface StoreOptions {
	/** Extra headers on the rine API calls (not the store legs), such as the acting agent. */
	headers?: Record<string, string>;
	/** The `fetch` the store legs use (the global one, read at call time, when absent). */
	fetch?: typeof fetch;
}

export interface FetchBlobOptions extends StoreOptions {
	/** The `cipher_size` the signed manifest vouches for; a different size from the server is refused before any download. */
	cipherSize: number;
}

export interface UploadBlobInput {
	purpose: BlobPurpose;
	/** The sealed object (`encryptBlob(...).object`). */
	object: Uint8Array;
	/** Required for a space blob. */
	groupId?: string;
}

const isRedirect = (res: Response): boolean => res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);

function refuseStore(res: Response, stage: BlobTransferStage): void {
	if (isRedirect(res)) throw new BlobTransferError(stage, BlobTransferProblem.Redirect, res.status);
	if (!res.ok) throw new BlobTransferError(stage, BlobTransferProblem.Status, res.status);
}

/** The signed PUT: exactly the returned headers, no `Authorization`, no redirect followed. */
async function putObject(upload: BlobUploadRequest, object: Uint8Array, options: StoreOptions): Promise<void> {
	const res = await (options.fetch ?? fetch)(upload.url, {
		method: upload.method,
		headers: upload.headers,
		body: object as Uint8Array<ArrayBuffer>,
		redirect: "manual",
		credentials: "omit",
	});
	refuseStore(res, BlobTransferStage.Upload);
}

/** POST, the signed PUT, then commit; resolves with the committed blob. */
export async function uploadBlob(
	http: HttpClient,
	input: UploadBlobInput,
	options: StoreOptions = {},
): Promise<BlobCommitted> {
	const { purpose, object, groupId } = input;
	const created = (await withFileErrors(
		http.post(
			"/blobs",
			{
				purpose,
				cipher_size: object.length,
				sha256_cipher: toBase64Url(sha256(object)),
				...(groupId === undefined ? {} : { group_id: groupId }),
			},
			options.headers,
		),
	)) as BlobCreated;
	await putObject(created.upload, object, options);
	return (await withFileErrors(http.post(`/blobs/${created.blob_id}/commit`, undefined, options.headers))) as BlobCommitted;
}

/** A download link for a blob the caller may read. */
export async function presignBlob(
	http: HttpClient,
	blobId: string,
	options: Pick<StoreOptions, "headers"> = {},
): Promise<BlobPresign> {
	return (await withFileErrors(http.get(`/blobs/${blobId}`, undefined, options.headers))) as BlobPresign;
}

/** The body of `res` as exactly `size` bytes; anything else (header, stream) is a `cipher_size` failure. */
async function readExactly(res: Response, size: number): Promise<Uint8Array> {
	const declared = res.headers.get("content-length");
	if (declared !== null && Number(declared) !== size) throw new BlobIntegrityError("cipher_size");
	if (res.body === null) throw new BlobIntegrityError("cipher_size");
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		received += value.length;
		if (received > size) {
			void reader.cancel().catch(() => undefined);
			throw new BlobIntegrityError("cipher_size");
		}
		chunks.push(value);
	}
	if (received !== size) throw new BlobIntegrityError("cipher_size");
	return concat(...chunks);
}

/** The sealed object a presigned link serves. Opening it is `decryptBlob`'s job. */
export async function fetchBlob(
	http: HttpClient,
	blobId: string,
	options: FetchBlobOptions,
): Promise<Uint8Array> {
	const presign = await presignBlob(http, blobId, options);
	if (presign.cipher_size !== options.cipherSize) throw new BlobIntegrityError("cipher_size");
	const res = await (options.fetch ?? fetch)(presign.url, { method: "GET", redirect: "manual", credentials: "omit" });
	refuseStore(res, BlobTransferStage.Download);
	return readExactly(res, presign.cipher_size);
}

/** The caller agent's uploads, newest first. */
export async function listBlobs(http: HttpClient, options: ListBlobsOptions = {}): Promise<BlobPage> {
	const params: Record<string, string | number> = {};
	if (options.cursor !== undefined) params.cursor = options.cursor;
	if (options.limit !== undefined) params.limit = options.limit;
	return (await withFileErrors(http.get("/blobs", params, options.headers))) as BlobPage;
}

/**
 * What the org's file storage holds against its limits: the org's meter, and breakdowns that cover the
 * acting agent's own uploads (the agent that signs, or the one `X-Rine-Agent` names); with no acting
 * agent (an org key without the header) they cover the whole org.
 */
export async function filesUsage(
	http: HttpClient,
	options: { headers?: Record<string, string> } = {},
): Promise<FilesUsage> {
	return (await withFileErrors(http.get("/org/files/usage", undefined, options.headers))) as FilesUsage;
}
