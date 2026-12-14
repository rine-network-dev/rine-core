import {
	type MlsGroupFields,
	groupIsMls,
} from "./crypto/group-predicates.js";
import type { HttpClient } from "./http.js";
import type { MlsAdmissionResult } from "./mls-admission.js";
import { initMlsGroup, resumeMlsGroupAdmission } from "./mls-ops-admit.js";

/**
 * Found this group's MLS state if it was never founded, else continue its
 * admission: the one verb behind `rine group resume-admission`, the TS SDK's
 * `groups.resumeMlsAdmission()` and the MCP tool `rine_group_resume_admission`.
 *
 * Founding and continuing are the same loop at different points, so which one
 * this is comes down to whether the group is latched (`mls_group_id`). An
 * unlatched group has no state to continue from and is founded by
 * {@link initMlsGroup}, which seats the roster `/mls/init` reports; a latched
 * one — the founding that stopped at commit 5 of 39 — is continued by
 * {@link resumeMlsGroupAdmission} over its still-unseated members and live
 * invitees (`?outstanding=live`). Either way running it twice seats nobody the
 * second time. The server's own init window decides whether founding is allowed
 * yet, and says so if it is not.
 *
 * `reclaim` reaches the latched arm only: a group founded here has no orphans,
 * since every leaf in it was minted by the founding commits themselves.
 *
 * The sender-key refusal is NOT here. An open group never reaches this call:
 * each caller refuses it first, worded for its own surface.
 */
export async function resumeOrFoundMlsGroup(
	configDir: string,
	actingId: string,
	groupId: string,
	group: MlsGroupFields,
	client: HttpClient,
	headers?: Record<string, string>,
	opts: { reclaim?: boolean } = {},
): Promise<MlsAdmissionResult> {
	if (!groupIsMls(group)) {
		return initMlsGroup(configDir, actingId, groupId, client, headers);
	}
	return resumeMlsGroupAdmission(
		configDir,
		actingId,
		groupId,
		client,
		headers,
		opts,
	);
}
