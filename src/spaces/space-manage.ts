// The verbs that are not about one file's content: creating the space, and pruning old versions.
import { toBase64Url } from "../crypto/keys.js";
import { createSpace } from "./space-api.js";
import { pruneSpace } from "./space-api-entries.js";
import type { PruneBody, PruneResult } from "./space-api-entries-types.js";
import type { CreateSpaceBody, SpaceHistory, SpaceRead } from "./space-api-types.js";
import { keyCommitment, signEpoch } from "./space-keys.js";
import { pathTag } from "./space-path.js";
import { pathKeyCommitment } from "./space-path-commit.js";
import { ringContents, ringToRecord } from "./space-ring.js";
import { sealToSelf } from "./space-ring-rotate.js";
import { type SpaceHost, openSession, requireRing } from "./space-session.js";

const randomKey = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

/**
 * Creates the group's space: a fresh path key and epoch 0, the epoch signed over both commitments and
 * sealed to this agent alone (the other seats are filled on the next call of any member). The space
 * takes the group's id: the signature has to cover an id both sides already know, and the server
 * makes the space under the group's.
 */
export async function createSpaceFor(host: SpaceHost, history: SpaceHistory = "full"): Promise<SpaceRead> {
	const { http, groupId, self, state } = host;
	const spaceId = groupId;
	const ring = { pathKey: randomKey(), epochs: new Map([[0, randomKey()]]) };
	const commitment = keyCommitment(ring.epochs.get(0) as Uint8Array, spaceId, 0);
	const pathCommitment = pathKeyCommitment(ring.pathKey, spaceId);
	const body: CreateSpaceBody = {
		history,
		epoch: {
			key_commitment: toBase64Url(commitment),
			signature: toBase64Url(signEpoch(self.signingSeed, spaceId, 0, commitment, pathCommitment)),
			kid: self.signingKid,
		},
		path_key_commitment: toBase64Url(pathCommitment),
		envelope: sealToSelf(self, ringContents(spaceId, ring, 0)),
	};
	const space = await createSpace(http, groupId, body, host);
	state.storeRing(space.space_id, ringToRecord(ring));
	return space;
}

export interface PruneOptions {
	/** Only this entry; every entry when absent. */
	path?: string;
	/** Versions to keep per entry, newest first. */
	keep: number;
	olderThanDays?: number;
	dryRun?: boolean;
}

/** Drops the content of old versions; their chain rows stay, so the history still verifies. */
export async function pruneVersions(host: SpaceHost, options: PruneOptions): Promise<PruneResult> {
	const session = await openSession(host);
	const body: PruneBody = { keep: options.keep };
	if (options.path !== undefined) body.path_tag = pathTag(requireRing(session).pathKey, options.path);
	if (options.olderThanDays !== undefined) body.older_than_days = options.olderThanDays;
	if (options.dryRun !== undefined) body.dry_run = options.dryRun;
	return pruneSpace(host.http, host.groupId, body, host);
}
