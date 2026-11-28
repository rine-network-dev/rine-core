// Recovery from the 24-word phrase: the agents' keys are rebuilt,
// then each restored agent is reseated in its closed groups (`recover-reseat.ts`).
import { orgSigner } from "./assertion.js";
import type { AgentRead, ListResponse } from "./api-types.js";
import { cacheToken } from "./config.js";
import type { CustodyDirs } from "./custody.js";
import {
	deriveOrg,
	entropyFromPhrase,
	orgWords,
	saveAgentKeys,
} from "./crypto/index.js";
import { RineApiError, namesClockSkew } from "./errors.js";
import { HttpClient } from "./http.js";
import { type GapMarker, listGapMarkers } from "./mls-escrow-gap-list.js";
import { configDirAt } from "./config-location.js";
import { assertFreshOwnerDir } from "./owner.js";
import { principalString } from "./principal.js";
import {
	type AgentRecovery,
	AgentRecoveryStatus,
	type CheckedAgent,
	checkAgentRecovery,
	deriveOrgBranches,
} from "./recover-agent.js";
import { saveOwnerIdentity } from "./recover-owner.js";
import type { GroupReseat } from "./recover-reseat.js";
import { seatRestoredAgents } from "./restore-agent.js";
import { fetchOAuthToken } from "./token.js";

export interface RecoveryReport {
	org_id: string;
	org_words: string;
	branches: string[];
	agents: AgentRecovery[];
	/** One row per closed group a restored agent held a seat in. */
	closed_groups: GroupReseat[];
	/** Every escrow gap marker on disk for the restored agents, not only this run's. */
	gap_markers: GapMarker[];
	/** What the report must tell the user. */
	notes: readonly string[];
}

/** Thrown for a phrase that is not 24 valid BIP39 words. */
export { PhraseError } from "./crypto/phrase.js";

export const NO_ORG_FOR_PHRASE =
	"no org matches this phrase: check each word, or the org was erased";

export const RECOVERY_NOTES: readonly string[] = [
	"Closed-group seats are restored from the current epoch on. Your local copy of earlier closed-group messages is gone; the org reader still shows every escrowed epoch.",
	"Sender-key open groups redistribute keys on the next send.",
	"Wallet keys are random and are not recovered.",
	"1:1 history at every generation is readable again.",
];

/**
 * Rebuild an org and its agents from the recovery phrase. `onOrgWords` runs before
 * any network call so the user can check the words against a record. The phrase is
 * never echoed: no error or report string contains any of it.
 */
export async function performRecovery(
	apiUrl: string,
	dirs: CustodyDirs,
	profile: string,
	phrase: string,
	onOrgWords?: (words: string) => void,
): Promise<RecoveryReport> {
	assertFreshOwnerDir(dirs.ownerDir, configDirAt(dirs.configDir));
	const root = entropyFromPhrase(phrase);
	const org = deriveOrg(root);
	const words = orgWords(org.orgId);
	onOrgWords?.(words);

	const signer = orgSigner(org);
	let token: { access_token: string; expires_in: number };
	try {
		token = await fetchOAuthToken(apiUrl, signer);
	} catch (err) {
		if (
			err instanceof RineApiError &&
			err.status === 401 &&
			!namesClockSkew(err.status, err.body)
		) {
			throw new Error(NO_ORG_FOR_PHRASE);
		}
		throw err;
	}
	const client = new HttpClient({
		apiUrl,
		tokenFn: async () => token.access_token,
		canRefresh: false,
		ownIdentity: { orgId: org.orgId, agentIds: [] },
	});

	const derivedBranches = await deriveOrgBranches(client, org);
	const { items } = (await client.get("/agents")) as ListResponse<AgentRead>;

	// Every agent is checked before any key is written, so a failure partway
	// through leaves the device's keys as they were.
	const checked: CheckedAgent[] = [];
	for (const agent of items) {
		checked.push(
			await checkAgentRecovery(client, dirs.configDir, org.orgId, derivedBranches, agent),
		);
	}
	for (const { recovery, keys } of checked) {
		if (keys !== undefined) saveAgentKeys(dirs.configDir, recovery.agent_id, keys);
	}
	const agents = checked.map((entry) => entry.recovery);

	const restored = agents
		.filter((agent) => agent.status === AgentRecoveryStatus.Restored)
		.map((agent) => agent.agent_id);
	const closedGroups = await seatRestoredAgents(client, dirs.configDir, restored);

	saveOwnerIdentity(dirs.ownerDir, profile, root, org.orgId);
	cacheToken(dirs.ownerDir, principalString(signer.principal), token);

	return {
		org_id: org.orgId,
		org_words: words,
		branches: [...derivedBranches.keys()],
		agents,
		closed_groups: closedGroups,
		gap_markers: restored.flatMap((agentId) => listGapMarkers(dirs.configDir, agentId)),
		notes: RECOVERY_NOTES,
	};
}
