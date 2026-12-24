/**
 * A seal scope: the readers a caller allows one MLS group post to reach.
 *
 * The check runs on the ratchet tree of the handle the seal itself opened, so it
 * cannot race a commit that lands after an earlier look at the group. The tree
 * is the set of agents that can decrypt the post, never the server's roster.
 */
import type { MlsGroup } from "@rine-network/mls";
import { admissionKey } from "./mls-admission.js";
import { agentIdOfIdentity } from "./mls-commit-admission.js";

/** What a caller of a group seal may ask of it. */
export interface MlsSealOptions {
	/**
	 * Agent ids the post may reach. When set, the seal refuses unless every leaf of the
	 * tree other than the sender's own is one of them.
	 */
	allowedMembers?: readonly string[];
}

/** The tree holds a leaf outside the set the caller allowed, so nothing was sealed. */
export class MlsMembersChanged extends Error {
	readonly code = "mls_members_changed";

	constructor(public readonly groupId: string) {
		super(
			`Group ${groupId} has a member that was not allowed when this post was cleared, ` +
				"so nothing was sealed.",
		);
		this.name = "MlsMembersChanged";
	}
}

/**
 * Whether every leaf of `group`'s tree other than the sender's own is an agent in `allowed`.
 * A leaf whose identity is not an agent id counts as outside the set.
 */
export function treeIsWithin(group: MlsGroup, allowed: readonly string[]): boolean {
	const permitted = new Set(allowed.map(admissionKey));
	const own = group.currentMemberIndex();
	return group.memberIdentities().every((leaf) => {
		if (leaf.index === own) return true;
		const agentId = agentIdOfIdentity(leaf.identity);
		return agentId !== null && permitted.has(admissionKey(agentId));
	});
}

/** Throw {@link MlsMembersChanged} unless {@link treeIsWithin} holds. */
export function assertTreeWithin(group: MlsGroup, groupId: string, allowed: readonly string[]): void {
	if (!treeIsWithin(group, allowed)) throw new MlsMembersChanged(groupId);
}
