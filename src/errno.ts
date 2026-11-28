// A failed file call read by its errno code, never by its message.

/** The errno code of a failed file call (`ENOENT`, `EEXIST`, ...), or undefined when `error` has none. */
export function errnoCode(error: unknown): string | undefined {
	const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
	return typeof code === "string" ? code : undefined;
}

/** Whether `error` is a failed file call whose errno code is one of `codes`. */
export function isErrno(error: unknown, ...codes: readonly string[]): boolean {
	const code = errnoCode(error);
	return code !== undefined && codes.includes(code);
}

/**
 * Whether a failed read says nothing is at the path: it is gone, or a part of it is not a folder.
 *
 * 🔴 Absent is an ANSWER (the caller holds no state); any other failure (EACCES, EIO) is a
 * broken installation, and letting it answer as absent turns a store that cannot be opened
 * into a confident "never there". A caller rethrows what this refuses.
 */
export function isAbsentError(error: unknown): boolean {
	return isErrno(error, "ENOENT", "ENOTDIR");
}

/** Whether `error` is a failed file call refused for lack of permission (`EACCES` or `EPERM`). */
export function isPermissionError(error: unknown): boolean {
	return isErrno(error, "EACCES", "EPERM");
}
