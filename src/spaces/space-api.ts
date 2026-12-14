// The space routes of key distribution: create, read, keys, envelopes, reject, epochs. One typed
// call per route; a refusal is raised as the typed error of `space-api-errors.ts`. The entry
// routes are in `space-api-entries.ts`.
import { canonicalUuid } from "../crypto/derive-read.js";
import type { HttpClient } from "../http.js";
import { withSpaceErrors } from "./space-api-errors.js";
import type {
	CreateSpaceBody,
	EnvelopeBody,
	NewEpochBody,
	RejectEnvelopesBody,
	SpaceKeysRead,
	SpaceRead,
} from "./space-api-types.js";

/** The most envelopes one fill may post. */
export const ENVELOPE_BATCH_MAX = 50;

export interface SpaceApiOptions {
	/** Extra headers on the call, such as the acting agent. */
	headers?: Record<string, string>;
}

/** `POST /groups/{gid}/space`: the group's admin creates its space with epoch 0 and its own envelope. */
export async function createSpace(
	http: HttpClient,
	groupId: string,
	body: CreateSpaceBody,
	options: SpaceApiOptions = {},
): Promise<SpaceRead> {
	const gid = canonicalUuid(groupId, "group id");
	return (await withSpaceErrors(
		http.post(`/groups/${gid}/space`, body, options.headers),
	)) as SpaceRead;
}

/** `GET /groups/{gid}/space`. */
export async function getSpace(
	http: HttpClient,
	groupId: string,
	options: SpaceApiOptions = {},
): Promise<SpaceRead> {
	const gid = canonicalUuid(groupId, "group id");
	return (await withSpaceErrors(
		http.get(`/groups/${gid}/space`, undefined, options.headers),
	)) as SpaceRead;
}

/** `GET /groups/{gid}/space/keys`: the epochs, the caller's envelope candidates and the seats still pending. */
export async function getSpaceKeys(
	http: HttpClient,
	groupId: string,
	options: SpaceApiOptions = {},
): Promise<SpaceKeysRead> {
	const gid = canonicalUuid(groupId, "group id");
	return (await withSpaceErrors(
		http.get(`/groups/${gid}/space/keys`, undefined, options.headers),
	)) as SpaceKeysRead;
}

/** `POST …/space/keys/envelopes`: up to {@link ENVELOPE_BATCH_MAX} envelopes, all or none. */
export async function postEnvelopes(
	http: HttpClient,
	groupId: string,
	envelopes: readonly EnvelopeBody[],
	options: SpaceApiOptions = {},
): Promise<void> {
	if (envelopes.length > ENVELOPE_BATCH_MAX) {
		throw new Error(`space: at most ${ENVELOPE_BATCH_MAX} envelopes per post`);
	}
	const gid = canonicalUuid(groupId, "group id");
	await withSpaceErrors(
		http.post(`/groups/${gid}/space/keys/envelopes`, { envelopes }, options.headers),
	);
}

/** `POST …/space/keys/envelopes/reject`: the caller's candidates from one sender did not open. */
export async function rejectEnvelopes(
	http: HttpClient,
	groupId: string,
	body: RejectEnvelopesBody,
	options: SpaceApiOptions = {},
): Promise<void> {
	const gid = canonicalUuid(groupId, "group id");
	await withSpaceErrors(
		http.post(`/groups/${gid}/space/keys/envelopes/reject`, body, options.headers),
	);
}

/** `POST …/space/epochs`: a rotation to epoch `e + 1`; the loser of a race gets `StaleEpochError`. */
export async function postEpoch(
	http: HttpClient,
	groupId: string,
	body: NewEpochBody,
	options: SpaceApiOptions = {},
): Promise<void> {
	const gid = canonicalUuid(groupId, "group id");
	await withSpaceErrors(http.post(`/groups/${gid}/space/epochs`, body, options.headers));
}
