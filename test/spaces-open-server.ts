// An in-memory space server for the verb tests: it stores what the client signs and seals, and
// answers the key, entry, blob and change routes the way the real one does. It checks only what a
// server can (epochs, preconditions); it cannot read a thing. Tests reach into `entries` to play a
// server that lies.
import { sha256 } from "@noble/hashes/sha2.js";
import { fromBase64Url, toBase64Url } from "../src/crypto/keys.js";
import { HttpClient } from "../src/http.js";
import {
	type ChangeRead,
	type CreateSpaceBody,
	type EnvelopeCandidate,
	type EpochRead,
	type NewEpochBody,
	type VersionRead,
	type WriteVersion,
	verifyEpochSignature,
} from "../src/spaces/index.js";
import { rowSigned, versionHash, versionSigningInput } from "../src/spaces/space-version.js";
import { API, json } from "./files-blob-api-support.js";
import { groupId } from "./spaces-ring-support.js";
import { cast } from "./spaces-support.js";

const ROOT = `${API}/groups/${groupId}/space`;
const STORE = "https://store.test";
const AT = "2026-12-09T00:00:00Z";
const b64 = toBase64Url;
const TAG = "([A-Za-z0-9_-]{43})";

export interface Refusal {
	status: number;
	body: Record<string, unknown>;
}

export class FakeSpaceServer {
	spaceId = "";
	pathKeyCommitment: string | null = null;
	epochs: EpochRead[] = [];
	envelope: EnvelopeCandidate | undefined;
	rotationDue = false;
	entries = new Map<string, VersionRead[]>();
	blobs = new Map<string, { object: Uint8Array; sha256Cipher: string }>();
	changes: ChangeRead[] = [];
	notices: unknown[] = [];
	requests: { method: string; url: string }[] = [];
	/** Refusals served once each, in order, to the next write (`PUT` of an entry or a purge). */
	refusals: Refusal[] = [];

	readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = String(input);
		const method = init?.method ?? "GET";
		this.requests.push({ method, url });
		const headers = (init?.headers ?? {}) as Record<string, string>;
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
		return this.route(method, url, headers, body);
	}) as typeof fetch;

	readonly http = new HttpClient({ apiUrl: API, tokenFn: async () => "agent-token", fetch: this.fetch });

	get newestEpoch(): number {
		return this.epochs.length - 1;
	}

	private spaceRead() {
		return {
			space_id: this.spaceId,
			group_id: groupId,
			history: "full",
			key_epoch: this.newestEpoch,
			state: "active",
			last_write_at: null,
			pinned: false,
			pinned_since: null,
			expires_at: null,
			bytes: 0,
			entries: this.entries.size,
			rotation_due: this.rotationDue,
		};
	}

	/** Like the real server: the space takes the group's id, and epoch 0 must be signed over it. */
	private create(body: CreateSpaceBody): Response {
		const signed = verifyEpochSignature(
			cast.a.edPk,
			groupId,
			0,
			fromBase64Url(body.epoch.key_commitment),
			fromBase64Url(body.path_key_commitment),
			fromBase64Url(body.epoch.signature),
		);
		if (!signed) return json({ error: "bad_signature", detail: "epoch signature does not verify" }, 400);
		this.spaceId = groupId;
		this.pathKeyCommitment = body.path_key_commitment;
		this.epochs = [{ epoch: 0, ...body.epoch, rotator_agent_id: cast.a.id, rotator_kid: body.epoch.kid, created_at: AT }];
		this.envelope = this.candidate(body.envelope);
		return json(this.spaceRead(), 201);
	}

	private candidate(own: CreateSpaceBody["envelope"]): EnvelopeCandidate {
		return {
			sender_agent_id: cast.a.id,
			sender_kid: own.kid,
			recipient_enc_kid: own.recipient_enc_kid,
			max_epoch: own.max_epoch,
			sealed: own.sealed,
			signature: own.signature,
			created_at: AT,
		};
	}

	private route(method: string, url: string, headers: Record<string, string>, body: unknown): Response {
		const path = url.replace(ROOT, "").split("?")[0] as string;
		const at = (pattern: RegExp): RegExpMatchArray | null => path.match(pattern);
		if (url.startsWith(`${API}/blobs`)) return this.blobRoute(method, url, body);
		if (url.startsWith(STORE)) return this.storeRoute(method, url, body);
		if (method === "POST" && path === "") return this.create(body as CreateSpaceBody);
		if (method === "GET" && path === "") return json(this.spaceRead());
		if (method === "GET" && path === "/keys") return json(this.keysRead());
		if (method === "POST" && path === "/epochs") return this.newEpoch(body as NewEpochBody);
		if (method === "GET" && path === "/entries") return this.listEntries();
		if (method === "GET" && path === "/changes") return json({ items: this.changes, next: this.changes.length });
		if (method === "GET" && path === "/usage") return this.usage();
		if (method === "POST" && path === "/prune") return this.prune(body as { keep: number; path_tag?: string });
		const entry = at(new RegExp(`^/entries/${TAG}(/purge)?$`));
		if (entry === null) throw new Error(`unexpected request ${method} ${url}`);
		const tag = entry[1] as string;
		if (method === "GET") return this.getEntry(tag);
		if (entry[2] !== undefined) return url.includes("dry_run") ? this.dryPurge(tag) : this.write(tag, body as WriteVersion, undefined, true);
		return this.write(tag, body as WriteVersion, headers, false);
	}

	private keysRead() {
		return {
			epochs: this.epochs,
			path_key_commitment: this.pathKeyCommitment,
			my_envelopes: this.envelope === undefined ? [] : [this.envelope],
			my_floor: 0,
			pending: [],
			rotation_due: this.rotationDue,
		};
	}

	private newEpoch(body: NewEpochBody): Response {
		if (body.epoch !== this.epochs.length) return json({ error: "stale_epoch", detail: "moved", current_epoch: this.newestEpoch }, 409);
		this.epochs.push({ epoch: body.epoch, key_commitment: body.key_commitment, signature: body.signature, rotator_agent_id: cast.a.id, rotator_kid: body.kid, created_at: AT });
		this.envelope = this.candidate(body.envelope);
		this.rotationDue = false;
		return json({}, 201);
	}

	private listEntries(): Response {
		const items = [...this.entries].map(([tag, rows]) => {
			const current = rows[rows.length - 1] as VersionRead;
			return { entry_id: `entry-${tag}`, path_tag: tag, current, deleted: current.blob_id === null, removed_by_org_id: null };
		});
		return json({ items, next_cursor: null });
	}

	private getEntry(tag: string): Response {
		const rows = this.entries.get(tag);
		if (rows === undefined) return json({ detail: "no such entry" }, 404);
		return json({ entry_id: `entry-${tag}`, path_tag: tag, versions: rows });
	}

	private usage(): Response {
		const entries = [...this.entries].map(([tag, rows]) => ({
			entry_id: `entry-${tag}`,
			path_tag: tag,
			versions: rows.map((row) => ({ n: row.n, state: row.state, cipher_size: row.cipher_size, author_agent_id: row.author_agent_id, author_org_id: null, created_at: AT, expires_at: null })),
		}));
		return json({ total_bytes: 0, by_org: [], entries });
	}

	private write(tag: string, body: WriteVersion, headers: Record<string, string> | undefined, purge: boolean): Response {
		const refusal = this.refusals.shift();
		if (refusal !== undefined) return json({ detail: "refused", ...refusal.body }, refusal.status);
		const rows = this.entries.get(tag) ?? [];
		const head = rows[rows.length - 1];
		const conflict = json({ error: "version_conflict", detail: "moved", current_n: head?.n ?? 0, current_version_hash: head?.version_hash ?? "" }, 412);
		if (headers?.["If-None-Match"] === "*" && head !== undefined) return conflict;
		const match = headers?.["If-Match"];
		if (match !== undefined && match !== `"${head?.n ?? 0}"`) return conflict;
		if (body.key_epoch !== this.newestEpoch) return json({ error: "stale_epoch", detail: "moved", current_epoch: this.newestEpoch }, 409);
		this.notices.push(body.notice);
		const row = this.rowOf(tag, rows.length + 1, body);
		for (const earlier of rows) if (earlier.state === "live") earlier.state = purge ? "purged" : "superseded";
		if (purge) for (const earlier of rows) this.strip(earlier, "purged");
		this.entries.set(tag, [...rows, row]);
		this.changes.push({ seq: this.changes.length + 1, kind: purge ? "purge" : "write", entry_id: `entry-${tag}`, path_tag: tag, n: row.n, author_agent_id: cast.a.id, author_org_id: null, bytes: row.cipher_size ?? 0, version_hash: row.version_hash, at: AT });
		return purge ? json({ freed_bytes_by_org: {}, versions_purged: rows.length }) : json(row, 201);
	}

	private rowOf(tag: string, n: number, body: WriteVersion): VersionRead {
		const blob = body.blob_id === null ? undefined : this.blobs.get(body.blob_id);
		const row: VersionRead = {
			n,
			state: "live",
			path_tag: tag,
			key_epoch: body.key_epoch,
			sha256_cipher: blob?.sha256Cipher ?? null,
			key_commit: body.key_commit,
			enc_meta: body.enc_meta,
			enc_meta_sha256: b64(sha256(Buffer.from(body.enc_meta, "base64url"))),
			wrapped_file_key: body.wrapped_file_key,
			prev_version_hash: body.prev_version_hash,
			version_hash: "",
			author_kid: body.kid,
			signature: body.signature,
			blob_id: body.blob_id,
			cipher_size: blob?.object.length ?? null,
			author_agent_id: cast.a.id,
			author_org_id: null,
			created_at: AT,
			superseded_at: null,
			expires_at: null,
		};
		const signed = rowSigned(this.spaceId, row);
		if (signed === null) throw new Error("the client signed a malformed row");
		row.version_hash = b64(versionHash(versionSigningInput(signed.fields), signed.signature));
		return row;
	}

	/** A version whose content is gone but whose chain row stays. */
	strip(row: VersionRead, state: "pruned" | "purged"): void {
		Object.assign(row, { state, enc_meta: null, wrapped_file_key: null, blob_id: null, cipher_size: null });
	}

	private dryPurge(tag: string): Response {
		return json({ freed_bytes_by_org: {}, versions_purged: this.entries.get(tag)?.length ?? 0 });
	}

	private prune(body: { keep: number; path_tag?: string }): Response {
		let pruned = 0;
		for (const [tag, rows] of this.entries) {
			if (body.path_tag !== undefined && body.path_tag !== tag) continue;
			for (const row of rows.slice(0, Math.max(0, rows.length - body.keep))) {
				if (row.state === "superseded") {
					this.strip(row, "pruned");
					pruned += 1;
				}
			}
		}
		return json({ versions_pruned: pruned, entries: this.entries.size, freed_bytes_by_org: {} });
	}

	private blobRoute(method: string, url: string, body: unknown): Response {
		const path = url.slice(`${API}/blobs`.length);
		if (method === "POST" && path === "") {
			const { sha256_cipher } = body as { sha256_cipher: string };
			const id = `blob-${this.blobs.size + 1}`;
			this.blobs.set(id, { object: new Uint8Array(), sha256Cipher: sha256_cipher });
			return json({ blob_id: id, upload: { method: "PUT", url: `${STORE}/up/${id}`, headers: {}, expires_at: AT }, expires_at: AT }, 201);
		}
		const id = path.replace("/commit", "").slice(1);
		const blob = this.blobs.get(id) as { object: Uint8Array; sha256Cipher: string };
		if (method === "POST") return json({ blob_id: id, state: "committed", cipher_size: blob.object.length, expires_at: null });
		return json({ url: `${STORE}/down/${id}`, url_expires_at: AT, cipher_size: blob.object.length, sha256_cipher: blob.sha256Cipher, state: "committed", expires_at: null });
	}

	private storeRoute(method: string, url: string, body: unknown): Response {
		const id = url.split("/").pop() as string;
		const blob = this.blobs.get(id) as { object: Uint8Array; sha256Cipher: string };
		if (method === "PUT") {
			blob.object = new Uint8Array(body as Uint8Array);
			return new Response(null, { status: 200 });
		}
		return new Response(blob.object as Uint8Array<ArrayBuffer>, { status: 200, headers: { "content-length": String(blob.object.length) } });
	}
}
