// What every verb starts with: read the space and its keys, rotate if a seat left, fill the seats
// that wait for an envelope (after the rotation, so a fill never hands out an epoch the recipient
// must not get) and load the ring.
import type { HttpClient } from "../http.js";
import { getSpace, getSpaceKeys } from "./space-api.js";
import { SpaceRefusedError } from "./space-api-errors.js";
import type { SpaceKeysRead, SpaceRead } from "./space-api-types.js";
import { SpaceKeysPendingError } from "./space-open-errors.js";
import type { NoticeSealer } from "./space-notice.js";
import type { RingContext, RingDirectory, RingSelf, SpaceRing } from "./space-ring.js";
import { loadRing, newestEpochOf } from "./space-ring-open.js";
import { fillPendingEnvelopes } from "./space-ring-fill.js";
import { rotateIfDue } from "./space-ring-rotate.js";
import type { SpaceStateStore } from "./space-state.js";

/** Everything a verb needs that does not change between calls. */
export interface SpaceHost {
	http: HttpClient;
	groupId: string;
	self: RingSelf;
	directory: RingDirectory;
	state: SpaceStateStore;
	sealNotice: NoticeSealer;
	/** Extra headers on the rine API calls, such as the acting agent. */
	headers?: Record<string, string>;
	/** The `fetch` the object store legs use (the global one when absent). */
	fetch?: typeof fetch;
}

export interface SpaceSession {
	host: SpaceHost;
	space: SpaceRead;
	ctx: RingContext;
	keys: SpaceKeysRead;
	/** The keys this agent holds; undefined when it holds none. */
	ring: SpaceRing | undefined;
}

export function ringContext(host: SpaceHost, spaceId: string): RingContext {
	const { http, groupId, self, directory, state, headers } = host;
	return { http, groupId, spaceId, self, directory, state, headers };
}

/**
 * Opens a session. A refusal of the fill (a seat left meanwhile, say) is not this call's failure:
 * the fill is a courtesy to the other members, so only a transport error escapes it.
 */
export async function openSession(host: SpaceHost): Promise<SpaceSession> {
	const space = await getSpace(host.http, host.groupId, host);
	const ctx = ringContext(host, space.space_id);
	const keys = await rotateIfDue(ctx, await getSpaceKeys(host.http, host.groupId, host));
	try {
		await fillPendingEnvelopes(ctx, keys);
	} catch (error) {
		if (!(error instanceof SpaceRefusedError)) throw error;
	}
	return { host, space, ctx, keys, ring: await loadRing(ctx, keys) };
}

/** The ring, or {@link SpaceKeysPendingError} when this agent holds no key for the newest epoch. */
export function requireRing(session: SpaceSession): SpaceRing {
	const newest = newestEpochOf(session.keys);
	if (session.ring === undefined || newest === undefined || !session.ring.epochs.has(newest)) {
		throw new SpaceKeysPendingError();
	}
	return session.ring;
}
