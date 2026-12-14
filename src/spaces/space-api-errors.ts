// The server's refusals of a space route, as typed errors. A client reads `stale_epoch` and
// `rotation_required` for the epoch to rotate to, and `version_conflict` for the head to chain from,
// so those carry their fields; every other code is a `SpaceRefusedError` naming it. A code that is
// not a space code falls through to the file codes (a write names a blob) and then stays a plain
// `RineApiError`.
import { RineApiError } from "../errors.js";
import { fileErrorFromEnvelope } from "../files/blob-errors.js";

/** The `error` codes of the space routes that carry nothing beside the code. */
export const SPACE_REFUSAL_CODES = [
	"space_not_found",
	"space_exists",
	"space_needs_closed_group",
	"space_requires_closed_group",
	"space_read_only",
	"admin_required",
	"recipient_not_seated",
	"epoch_unknown",
	"epoch_before_join",
	"envelope_exists",
	"precondition_required",
	"write_not_permitted",
	"purge_not_permitted",
	"bad_signature",
	"notice_mismatch",
] as const;
export type SpaceRefusal = (typeof SPACE_REFUSAL_CODES)[number];

const REFUSALS: ReadonlySet<string> = new Set(SPACE_REFUSAL_CODES);

export const STALE_EPOCH_CODE = "stale_epoch";
export const ROTATION_REQUIRED_CODE = "rotation_required";
export const VERSION_CONFLICT_CODE = "version_conflict";
export const SPACE_LIMIT_CODE = "space_limit";

/** A space route refused the call with a code that carries no field. Branch on `refusal`. */
export class SpaceRefusedError extends Error {
	constructor(
		readonly refusal: SpaceRefusal,
		readonly status: number,
		detail: string,
	) {
		super(`${status}: ${detail}`);
		this.name = "SpaceRefusedError";
	}
}

/** The space moved to a newer key epoch than the one the call was made at; refetch and retry once. */
export class StaleEpochError extends Error {
	readonly code = STALE_EPOCH_CODE;

	constructor(readonly currentEpoch: number) {
		super(`The space moved to key epoch ${currentEpoch}`);
		this.name = "StaleEpochError";
	}
}

/** A seat left or lost its key since the newest epoch: rotate before writing. */
export class RotationRequiredError extends Error {
	readonly code = ROTATION_REQUIRED_CODE;

	constructor(readonly currentEpoch: number) {
		super("The space key must be rotated first");
		this.name = "RotationRequiredError";
	}
}

/** The entry changed since the version the write was based on. */
export class VersionConflictError extends Error {
	readonly code = VERSION_CONFLICT_CODE;

	constructor(
		readonly currentN: number,
		readonly currentVersionHash: string,
	) {
		super(`The entry is at version ${currentN}`);
		this.name = "VersionConflictError";
	}
}

/** The owner organization has the most spaces its tier allows. */
export class SpaceLimitError extends Error {
	readonly code = SPACE_LIMIT_CODE;

	constructor(readonly limit: number) {
		super(`The organization already owns ${limit} spaces`);
		this.name = "SpaceLimitError";
	}
}

export type SpaceApiError =
	| SpaceRefusedError
	| StaleEpochError
	| RotationRequiredError
	| VersionConflictError
	| SpaceLimitError;

const count = (value: unknown): number => (Number.isSafeInteger(value) ? (value as number) : 0);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The typed refusal a failed space response carries, or undefined when its code is not a space code. */
export function spaceErrorFromEnvelope(error: RineApiError): SpaceApiError | undefined {
	const body = error.body ?? {};
	switch (error.code) {
		case STALE_EPOCH_CODE:
			return new StaleEpochError(count(body.current_epoch));
		case ROTATION_REQUIRED_CODE:
			return new RotationRequiredError(count(body.current_epoch));
		case VERSION_CONFLICT_CODE:
			return new VersionConflictError(count(body.current_n), text(body.current_version_hash));
		case SPACE_LIMIT_CODE:
			return new SpaceLimitError(count(body.limit));
		default:
			return error.code !== undefined && REFUSALS.has(error.code)
				? new SpaceRefusedError(error.code as SpaceRefusal, error.status, error.detail)
				: undefined;
	}
}

/** `call`'s result, or its refusal as the typed space or file error; any other failure passes through. */
export async function withSpaceErrors<T>(call: Promise<T>): Promise<T> {
	try {
		return await call;
	} catch (error) {
		if (!(error instanceof RineApiError)) throw error;
		throw spaceErrorFromEnvelope(error) ?? fileErrorFromEnvelope(error) ?? error;
	}
}
