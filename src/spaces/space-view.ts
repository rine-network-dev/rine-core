// What a caller sees of a version: its verified status and, for a verified row this agent holds the
// keys for, its decrypted meta. Nothing here trusts a row the chain check did not clear.
import { fromBase64Url } from "../crypto/keys.js";
import type { VersionRead } from "./space-api-entries-types.js";
import { HOLDS_CONTENT, type VersionStatus } from "./space-chain.js";
import type { ListingAlarm } from "./space-errors.js";
import { SpaceMetaMismatchError } from "./space-errors.js";
import { type EpochSubkeys, epochSubkeys } from "./space-keys.js";
import { type FileMeta, type SpaceMeta, type VersionSlot, openMeta, unwrapFileKey } from "./space-meta.js";
import { SpaceVersionUnavailableError } from "./space-open-errors.js";
import type { VersionState } from "./space-version.js";
import type { SpaceRing } from "./space-ring.js";

/** Why a verified row shows no meta: no key for its epoch, or a meta that is not the entry's. */
export type SpaceUnreadable = "key_unavailable" | "space_meta_mismatch";

export interface SpaceVersionInfo {
	n: number;
	state: VersionState;
	status: VersionStatus;
	versionHash: string;
	keyEpoch: number;
	cipherSize: number | null;
	authorAgentId: string | null;
	createdAt: string;
	expiresAt: string | null;
	/** The decrypted meta; absent unless the row is verified, holds content or a delete, and its key is held. */
	meta?: SpaceMeta;
	unreadable?: SpaceUnreadable;
}

export interface SpaceEntryInfo {
	pathTag: string;
	/** The decrypted path; absent when the current version shows no meta. */
	path?: string;
	deleted: boolean;
	current: SpaceVersionInfo;
	/** An alarm the entry's own row raises (a row that does not rebuild its hash, say). */
	alarm: ListingAlarm | null;
}

export const slotOf = (spaceId: string, row: VersionRead): VersionSlot => ({
	spaceId,
	pathTag: row.path_tag,
	n: row.n,
	keyEpoch: row.key_epoch,
});

type Opened =
	| { ok: true; meta: SpaceMeta; subkeys: EpochSubkeys }
	| { ok: false; problem: SpaceUnreadable };

/** Opens a row's `enc_meta` under the epoch key this ring holds for it, with the path binding check. */
function openRowMeta(ring: SpaceRing, spaceId: string, row: VersionRead): Opened {
	const epochKey = ring.epochs.get(row.key_epoch);
	if (epochKey === undefined || row.enc_meta === null) return { ok: false, problem: "key_unavailable" };
	const subkeys = epochSubkeys(epochKey, spaceId);
	try {
		const meta = openMeta(subkeys.metaKey, ring.pathKey, fromBase64Url(row.enc_meta), slotOf(spaceId, row));
		return { ok: true, meta, subkeys };
	} catch (error) {
		if (error instanceof SpaceMetaMismatchError) return { ok: false, problem: "space_meta_mismatch" };
		throw error;
	}
}

/** A row as a caller sees it. Meta is opened only for a verified row: an unverified row is shown, not read. */
export function describeVersion(
	ring: SpaceRing | undefined,
	spaceId: string,
	row: VersionRead,
	status: VersionStatus,
): SpaceVersionInfo {
	const info: SpaceVersionInfo = {
		n: row.n,
		state: row.state,
		status,
		versionHash: row.version_hash,
		keyEpoch: row.key_epoch,
		cipherSize: row.cipher_size,
		authorAgentId: row.author_agent_id,
		createdAt: row.created_at,
		expiresAt: row.expires_at,
	};
	if (status !== "verified" || ring === undefined || row.enc_meta === null) return info;
	const opened = openRowMeta(ring, spaceId, row);
	if (opened.ok) info.meta = opened.meta;
	else info.unreadable = opened.problem;
	return info;
}

/** The blob a version points at and the key that opens it. */
export interface Content {
	blobId: string;
	cipherSize: number;
	sha256Cipher: Uint8Array;
	keyCommit: Uint8Array;
	fileKey: Uint8Array;
}

/** The meta and content of a version that holds a file, or the reason this client cannot use it. */
export function requireContent(
	ring: SpaceRing,
	spaceId: string,
	row: VersionRead,
	status: VersionStatus,
): { meta: FileMeta; content: Content } {
	if (status !== "verified") throw new SpaceVersionUnavailableError("not_verified");
	if (!HOLDS_CONTENT.has(row.state)) throw new SpaceVersionUnavailableError("no_content");
	const opened = openRowMeta(ring, spaceId, row);
	if (!opened.ok) {
		throw new SpaceVersionUnavailableError(opened.problem === "key_unavailable" ? "key_unavailable" : "meta_unreadable");
	}
	if ("deleted" in opened.meta) throw new SpaceVersionUnavailableError("deleted");
	const { blob_id: blobId, cipher_size: cipherSize, wrapped_file_key: wrapped } = row;
	if (blobId === null || cipherSize === null || wrapped === null || row.sha256_cipher === null || row.key_commit === null) {
		throw new SpaceVersionUnavailableError("no_content");
	}
	try {
		const fileKey = unwrapFileKey(opened.subkeys.wrapKey, fromBase64Url(wrapped), slotOf(spaceId, row));
		const content = {
			blobId,
			cipherSize,
			sha256Cipher: fromBase64Url(row.sha256_cipher),
			keyCommit: fromBase64Url(row.key_commit),
			fileKey,
		};
		return { meta: opened.meta, content };
	} catch (error) {
		if (error instanceof SpaceMetaMismatchError) throw new SpaceVersionUnavailableError("meta_unreadable");
		throw error;
	}
}
