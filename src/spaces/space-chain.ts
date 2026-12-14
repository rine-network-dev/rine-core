// Verifying an entry's version listing: the hash chain, each row's status, the alarms and `current_n`.
import { sha256 } from "@noble/hashes/sha2.js";
import { fromBase64Url, toBase64Url } from "../crypto/keys.js";
import type { ListingAlarm } from "./space-errors.js";
import {
	type SpaceVersionRow,
	type VersionState,
	rowSigned,
	verifyRowSignature,
	versionHash,
	versionSigningInput,
} from "./space-version.js";

/** How a reader judges one version. `unverified` means only that the author's key is unknown. */
export type VersionStatus =
	| "verified"
	| "author_erased"
	| "unverified"
	| "bad_signature";

/** A version the client has seen: its high-water mark, or a signed `space_update` notice. */
export interface VersionMark {
	n: number;
	version_hash: string;
}

/** The states that hold content: a row in one of them must carry its `enc_meta`. */
export const HOLDS_CONTENT: ReadonlySet<VersionState> = new Set(["live", "superseded"]);

export interface ListingVerdict {
	/** At most one alarm; the rank is chain broken, then rollback, then bad signature. */
	alarm: ListingAlarm | null;
	/** Null when the chain is broken: no per-version status is trusted then. */
	statuses: { n: number; status: VersionStatus }[] | null;
	/** The newest `verified` row whose state holds content; null when there is none or the chain is broken. */
	currentN: number | null;
}

/** The `n` and `prev_version_hash` a new version of an entry takes; null for the first. */
export interface ChainLink {
	n: number;
	prevVersionHash: Uint8Array | null;
}

export interface VerifyListingInput {
	spaceId: string;
	/** The tag of the entry that was asked for; a row under any other tag breaks the chain. */
	pathTag: string;
	/** Oldest first, as the server lists them. */
	rows: readonly SpaceVersionRow[];
	/**
	 * The public signing key a `kid` names for `row`, valid when that row was written, or undefined
	 * when the author's key cannot be found.
	 */
	keyOf: (kid: string, row: SpaceVersionRow) => Uint8Array | undefined;
	highWater?: VersionMark | null;
	notices?: readonly VersionMark[];
}

/**
 * A row of this entry whose stored fields rebuild its own hash. A row holding content (`live` or
 * `superseded`) has an `enc_meta`; any row that carries one must match `enc_meta_sha256`, while a
 * tombstone-state row may carry none and is then held to the digest alone.
 */
function rowIsConsistent(
	spaceId: string,
	pathTag: string,
	row: SpaceVersionRow,
): boolean {
	if (row.path_tag !== pathTag) return false;
	const signed = rowSigned(spaceId, row);
	if (signed === null) return false;
	const rebuilt = versionHash(
		versionSigningInput(signed.fields),
		signed.signature,
	);
	if (toBase64Url(rebuilt) !== row.version_hash) return false;
	if (row.enc_meta === null) return !HOLDS_CONTENT.has(row.state);
	return toBase64Url(sha256(fromBase64Url(row.enc_meta))) === row.enc_meta_sha256;
}

function chainIsBroken(
	spaceId: string,
	pathTag: string,
	rows: readonly SpaceVersionRow[],
): boolean {
	return rows.some((row, i) => {
		if (!rowIsConsistent(spaceId, pathTag, row)) return true;
		const before = rows[i - 1];
		return (
			before !== undefined &&
			(row.n !== before.n + 1 || row.prev_version_hash !== before.version_hash)
		);
	});
}

function statusOf(
	spaceId: string,
	row: SpaceVersionRow,
	keyOf: VerifyListingInput["keyOf"],
): VersionStatus {
	const publicKey = keyOf(row.author_kid, row);
	if (publicKey === undefined)
		return row.state === "erased" ? "author_erased" : "unverified";
	return verifyRowSignature(spaceId, row, publicKey)
		? "verified"
		: "bad_signature";
}

/**
 * An older or forked state than one already seen. A mark at `n` needs row `n` in the listing with
 * the marked hash: a listing that starts above the mark, or lacks its row, hides a fork.
 */
export function isRollback(
	rows: readonly SpaceVersionRow[],
	marks: readonly VersionMark[],
): boolean {
	return marks.some(
		(mark) =>
			rows.find((row) => row.n === mark.n)?.version_hash !== mark.version_hash,
	);
}

/** Where a write or restore chains from: `max(n)`, even when that row reads `bad_signature`. */
export function nextLink(rows: readonly SpaceVersionRow[]): ChainLink {
	if (rows.length === 0) return { n: 1, prevVersionHash: null };
	const head = rows.reduce((newest, row) => (row.n > newest.n ? row : newest));
	return { n: head.n + 1, prevVersionHash: fromBase64Url(head.version_hash) };
}

/**
 * Judges a listing. The hash chain runs over every row, `bad_signature` rows included: a forged row
 * stays in the chain and is skipped only as content (never current, never restorable), so an honest
 * write chained from it verifies. An `unverified` row (unknown author) is skipped the same way, and
 * so is an `author_erased` one: state is neither signed nor hashed, so a head the server appends
 * without a key hides nothing whichever state it claims. Only a `verified` row that holds content
 * (`live` or `superseded`) is current.
 */
export function verifyListing(input: VerifyListingInput): ListingVerdict {
	const { spaceId, rows, keyOf } = input;
	if (chainIsBroken(spaceId, input.pathTag, rows)) {
		return { alarm: "space_chain_broken", statuses: null, currentN: null };
	}
	const statuses = rows.map((row) => ({
		n: row.n,
		status: statusOf(spaceId, row, keyOf),
	}));
	const current = rows
		.filter(
			(row, i) =>
				statuses[i]!.status === "verified" && HOLDS_CONTENT.has(row.state),
		)
		.at(-1);
	const marks = [
		...(input.highWater ? [input.highWater] : []),
		...(input.notices ?? []),
	];
	let alarm: ListingAlarm | null = null;
	if (isRollback(rows, marks)) alarm = "space_rollback";
	else if (statuses.some(({ status }) => status === "bad_signature"))
		alarm = "space_bad_signature";
	return {
		alarm,
		statuses,
		currentN: current?.n ?? null,
	};
}
