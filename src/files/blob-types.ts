// The wire shapes of the blob routes (`POST /blobs`, commit, `GET /blobs`, `GET /blobs/{id}`, org usage).
import type { BlobGoneReason } from "../errors-files.js";

/** What a blob is for: a message attachment, or the content of a space version. */
export const BlobPurpose = { Attachment: "attachment", Space: "space" } as const;
export type BlobPurpose = (typeof BlobPurpose)[keyof typeof BlobPurpose];

/** Where a blob stands; open, so a state a newer server adds still reads. */
export type BlobState = "pending" | "committed" | "deleting" | "gone" | "lost" | (string & {});

/** The signed request the client sends to the object store, to be used exactly as given. */
export interface BlobUploadRequest {
	method: "PUT";
	url: string;
	headers: Record<string, string>;
	expires_at: string;
}

export interface BlobCreated {
	blob_id: string;
	upload: BlobUploadRequest;
	expires_at: string;
}

export interface BlobCommitted {
	blob_id: string;
	state: BlobState;
	cipher_size: number;
	expires_at: string | null;
}

/** A download link: a presigned GET, valid for `url_expires_at`. */
export interface BlobPresign {
	url: string;
	url_expires_at: string;
	cipher_size: number;
	/** Only for a space blob; an attachment's hash comes from the signed manifest. */
	sha256_cipher?: string;
	state: BlobState;
	expires_at: string | null;
}

export interface BlobSpaceRef {
	group_id: string;
	path_tag: string;
	n: number;
}

/** One of the caller's uploads, as `GET /blobs` lists it. */
export interface BlobRow {
	blob_id: string;
	purpose: BlobPurpose;
	cipher_size: number;
	charged_bytes: number;
	state: BlobState;
	reason: BlobGoneReason | "upload_failed" | null;
	created_at: string;
	expires_at: string | null;
	message_ids: string[];
	space: BlobSpaceRef | null;
}

export interface BlobPage {
	items: BlobRow[];
	next_cursor: string | null;
}

export interface ListBlobsOptions {
	cursor?: string;
	limit?: number;
	/** Extra headers on the request, such as the acting agent. */
	headers?: Record<string, string>;
}

interface CountedBytes {
	count: number;
	bytes: number;
}

/** What the org's file storage holds and what its limits leave (`GET /org/files/usage`). */
export interface FilesUsage {
	used_bytes: number;
	limit_bytes: number;
	frees_at: string | null;
	segments: { space_current: number; superseded: number; attachments_sent: number };
	pending_bytes: number;
	by_space: { space_id: string; group_id: string; bytes: number }[];
	by_agent: { agent_id: string; bytes: number; objects: number }[];
	by_payer: { org_id: string; bytes_they_pay_for_us: number; bytes_we_pay_for_them: number }[];
	expiring: { d3: CountedBytes; d14: CountedBytes };
	suggestions: { kind: string; count: number; bytes_freed: number; filter: Record<string, string> }[];
	egress_today: number;
	uploads_today: number;
}

/** How a message lists the blobs it carries (`MessageRead.blobs`). */
export interface MessageBlobRef {
	blob_id: string;
	cipher_size: number;
	state: BlobState;
	reason: BlobGoneReason | "upload_failed" | null;
	expires_at: string | null;
}
