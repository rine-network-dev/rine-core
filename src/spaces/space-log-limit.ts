/** The most changes one `GET /groups/{id}/space/changes` page returns (the server's `le`). */
export const SPACE_LOG_LIMIT_MAX = 500;

/** `limit` as the space change feed takes it: a whole number from 1 to {@link SPACE_LOG_LIMIT_MAX}, or a RangeError saying so. */
export function checkSpaceLogLimit(limit: number): number {
	if (!Number.isInteger(limit) || limit < 1 || limit > SPACE_LOG_LIMIT_MAX) {
		throw new RangeError(`limit must be a whole number from 1 to ${SPACE_LOG_LIMIT_MAX}`);
	}
	return limit;
}
