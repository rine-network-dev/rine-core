// What the space verbs refuse on their own account, before or after the server is asked.

export const SPACE_KEYS_PENDING_CODE = "space_keys_pending";
export const SPACE_ENTRY_NOT_FOUND_CODE = "space_entry_not_found";
export const SPACE_VERSION_UNAVAILABLE_CODE = "space_version_unavailable";

/** This agent holds a seat but no key for the newest epoch yet: a member seals it one, then the call works. */
export class SpaceKeysPendingError extends Error {
	readonly code = SPACE_KEYS_PENDING_CODE;

	constructor() {
		super("This agent has no key for the space yet; a member must seal it one. Try again shortly.");
		this.name = "SpaceKeysPendingError";
	}
}

/** The path names no entry of the space. */
export class SpaceEntryNotFoundError extends Error {
	readonly code = SPACE_ENTRY_NOT_FOUND_CODE;

	constructor(readonly path: string) {
		super(`The space has no entry at ${path}.`);
		this.name = "SpaceEntryNotFoundError";
	}
}

/** Why a version cannot be read or restored. */
export type VersionProblem =
	| "no_such_version"
	| "deleted"
	| "not_verified"
	| "no_content"
	| "key_unavailable"
	| "meta_unreadable";

/** The version asked for has no content this client may show: it is a tombstone, forged, unknown or beyond this agent's keys. */
export class SpaceVersionUnavailableError extends Error {
	readonly code = SPACE_VERSION_UNAVAILABLE_CODE;

	constructor(readonly reason: VersionProblem) {
		super(`The space version cannot be used (${reason}).`);
		this.name = "SpaceVersionUnavailableError";
	}
}
