// The notice that rides with every write: a group post of type `rine.v1.space_update`, encrypted in
// the group's own mode. It names no path and no file name. A reader treats it as a hint and acts
// only on the verified listing, so a notice that is lost or refused costs nothing but the hint.
import type { GroupRead } from "../api-types.js";
import { groupAcceptsMlsSendOnly } from "../crypto/group-predicates.js";
import { MlsInitInFlightError } from "../crypto/mls-init-in-flight.js";
import { assertNoMlsDowngrade } from "../crypto/mls-downgrade.js";
import { encryptGroupMessage } from "../crypto/sender-key-seal.js";
import { assertGroupPostable } from "../group-postable.js";
import type { HttpClient } from "../http.js";
import { sealAndPostMlsGroupMessage } from "../mls-group-send.js";
import { getOrCreateSenderKey } from "../sender-key-ops.js";
import type { GroupNoticeBody } from "./space-api-entries-types.js";

export const SPACE_UPDATE_TYPE = "rine.v1.space_update";

/** What changed, as the change feed names it. */
export type NoticeKind = "write" | "delete" | "restore" | "purge";

/** The plaintext of a notice: enough to find the version, nothing about its content. */
export interface SpaceNotice {
	space_id: string;
	path_tag: string;
	n: number;
	version_hash: string;
	kind: NoticeKind;
	note?: string;
}

/**
 * Seals a notice and hands the sealed group post to `send`, which makes the call that carries it
 * (the write route, not a message route). An MLS group seals inside the callback so an escrow
 * retry repeats the send with the same ciphertext; a sender-key group seals first.
 */
export type NoticeSealer = <T>(
	notice: SpaceNotice,
	send: (post: GroupNoticeBody) => Promise<T>,
) => Promise<T>;

export interface GroupNoticeOptions {
	http: HttpClient;
	configDir: string;
	agentId: string;
	/** The group row as the server returned it: its handle, its encryption mode and its posting rule. */
	group: GroupRead;
	/** Extra headers on the calls, such as the acting agent. */
	headers?: Record<string, string>;
}

/**
 * The notice sealer for an agent that holds its keys in a config dir. The guards run before any
 * key leaves the machine, as they do for a message send: no downgrade from MLS, no post the
 * group's rule refuses.
 */
export function groupNoticeSealer(options: GroupNoticeOptions): NoticeSealer {
	const { http, configDir, agentId, group, headers } = options;
	const post = (fields: object): GroupNoticeBody => ({
		to_handle: group.handle,
		type: SPACE_UPDATE_TYPE,
		...fields,
	});
	return async (notice, send) => {
		const mlsOnly = groupAcceptsMlsSendOnly(group);
		assertNoMlsDowngrade(configDir, agentId, group.id, mlsOnly);
		assertGroupPostable(group);
		if (mlsOnly) {
			if (group.mls_group_id == null) throw new MlsInitInFlightError(group.handle);
			return sealAndPostMlsGroupMessage(
				{ configDir, agentId, client: http, extraHeaders: headers },
				group.id,
				notice,
				(fields) => send(post(fields)),
			);
		}
		const { state, groupId } = await getOrCreateSenderKey(http, configDir, agentId, group.handle, headers);
		const { result } = await encryptGroupMessage(configDir, agentId, groupId, state, notice);
		return send(post(result));
	};
}
