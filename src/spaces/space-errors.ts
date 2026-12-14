// Typed refusals of the space crypto layer. Codes match the vectors and the Python twin.
import type { NoteProblem } from "../files/manifest-names.js";

/** Why a space path is refused; the vectors pin the code for each case. */
export type PathProblem =
	| "not_string"
	| "empty"
	| "backslash"
	| "forbidden_character"
	| "edge_slash"
	| "path_too_long"
	| "bad_segment"
	| "segment_too_long";

/** Why a key envelope is refused, in the order a reader checks. */
export type EnvelopeRefusal =
	| "bad_signature"
	| "seal_open_failed"
	| "max_epoch_mismatch"
	| "epoch_below_floor"
	| "commitment_mismatch"
	| "path_key_mismatch";

/** Why a version's encrypted metadata does not belong to its entry. */
export type MetaMismatchReason = "decrypt" | "shape" | "path_tag";

/** The alarms a version listing can raise, in rank order (the first that applies wins). */
export type ListingAlarm =
	| "space_chain_broken"
	| "space_rollback"
	| "space_bad_signature";

export const SPACE_PATH_REFUSED_CODE = "space_path_refused";
export const SPACE_ENVELOPE_REFUSED_CODE = "space_envelope_refused";
export const SPACE_META_MISMATCH_CODE = "space_meta_mismatch";
export const SPACE_CHAIN_BROKEN_CODE = "space_chain_broken";
export const SPACE_ROLLBACK_CODE = "space_rollback";

/** A path that cannot be normalised into a space path. */
export class SpacePathError extends Error {
	readonly code = SPACE_PATH_REFUSED_CODE;

	constructor(readonly reason: PathProblem) {
		super(`Space path refused: ${reason}.`);
		this.name = "SpacePathError";
	}
}

/** A version note the character rules refuse; `code` is the refusal, as in the Python twin. */
export class SpaceNoteError extends Error {
	readonly code: NoteProblem;

	constructor(readonly reason: NoteProblem) {
		super(`A space version note is refused: ${reason}.`);
		this.name = "SpaceNoteError";
		this.code = reason;
	}
}

export const SPACE_META_TOO_LARGE_CODE = "space_meta_too_large";

/** A version's sealed metadata (path, name, media type, note) would pass the size the server takes. */
export class SpaceMetaTooLargeError extends Error {
	readonly code = SPACE_META_TOO_LARGE_CODE;

	constructor(
		readonly size: number,
		readonly limit: number,
	) {
		super(`The version's metadata is ${size} bytes sealed, over the ${limit} limit; shorten the path, name or note.`);
		this.name = "SpaceMetaTooLargeError";
	}
}

/** A key envelope a reader must not use. */
export class SpaceEnvelopeError extends Error {
	readonly code = SPACE_ENVELOPE_REFUSED_CODE;

	constructor(readonly reason: EnvelopeRefusal) {
		super(`Space key envelope refused: ${reason}.`);
		this.name = "SpaceEnvelopeError";
	}
}

/** A version whose metadata is not the entry's: a second `index.md` under a random tag, or a swapped row. */
export class SpaceMetaMismatchError extends Error {
	readonly code = SPACE_META_MISMATCH_CODE;

	constructor(readonly reason: MetaMismatchReason) {
		super(
			`A space version's metadata does not match its entry (${reason}); it is not shown.`,
		);
		this.name = "SpaceMetaMismatchError";
	}
}

/** The hash chain of an entry has a gap, a fork or a swapped row; no per-version status can be trusted. */
export class SpaceChainBrokenError extends Error {
	readonly code = SPACE_CHAIN_BROKEN_CODE;

	constructor() {
		super(
			"The version history of this entry does not chain; none of its versions can be trusted.",
		);
		this.name = "SpaceChainBrokenError";
	}
}

/** The server returned an older state than this client has seen, or omitted a version it announced. */
export class SpaceRollbackError extends Error {
	readonly code = SPACE_ROLLBACK_CODE;

	constructor() {
		super(
			"The server returned an older state of this entry than this client has already seen.",
		);
		this.name = "SpaceRollbackError";
	}
}
