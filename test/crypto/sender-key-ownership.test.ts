/**
 * A sender-key read persists the ratchet of whichever state opened the row, so
 * the state must be the server-named sender's own.
 *
 * Every member of an open group holds every member's chain key, so a member can
 * seal a post under a peer's key and sign it as itself. The envelope signature
 * checks out (it is the poster's own), the AES-GCM opens, and an unchecked read
 * would write the peer's ratchet back advanced: the peer's genuine post at that
 * index then fails to open for this reader. Python twin: `refuse_if_state_not_owned_by`.
 *
 * These drive the public `decryptGroupMessage`, not the helper.
 */

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HttpClient } from "../../src/http.js";
import { GroupAuthenticityError } from "../../src/crypto/message.js";
import { encryptGroupMessage } from "../../src/crypto/sender-key-seal.js";
import {
	loadSenderKeyStates,
	saveSenderKeyState,
} from "../../src/crypto/sender-keys-helpers.js";
import { generateSenderKey } from "../../src/crypto/sender-keys.js";
import { decryptGroupMessage } from "../../src/message-group.js";
import { World } from "./world.js";

const READER_ID = "11111111-1111-4111-8111-111111111111";
const VICTIM_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const GROUP_ID = "44444444-4444-4444-8444-444444444444";

describe("sender-key read refuses a state its sender does not own", () => {
	let dir: string;
	let world: World;

	beforeEach(() => {
		dir = fs.mkdtempSync(join(tmpdir(), "rine-sk-owner-"));
		world = new World();
		for (const id of [READER_ID, VICTIM_ID, MEMBER_ID]) {
			world.save(dir, world.addAgent({ id }));
		}
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	function client(): HttpClient {
		return world.client() as unknown as HttpClient;
	}

	/** The victim's chain index as the reader holds it. */
	function victimIndex(): number | undefined {
		return loadSenderKeyStates(dir, READER_ID, GROUP_ID).find(
			(s) => s.senderAgentId === VICTIM_ID,
		)?.messageIndex;
	}

	async function setup() {
		const victimKey = generateSenderKey(GROUP_ID, VICTIM_ID);
		// The reader and the member both hold the victim's key, as in any open group.
		saveSenderKeyState(dir, READER_ID, GROUP_ID, [{ ...victimKey }]);
		saveSenderKeyState(dir, VICTIM_ID, GROUP_ID, [{ ...victimKey }]);
		// The member's own key must be on its disk for the seal to be accepted.
		saveSenderKeyState(dir, MEMBER_ID, GROUP_ID, [
			generateSenderKey(GROUP_ID, MEMBER_ID),
		]);
		// The member seals under the VICTIM's key at the victim's next index and
		// signs as itself.
		const forged = await encryptGroupMessage(
			dir,
			MEMBER_ID,
			GROUP_ID,
			{ ...victimKey },
			{ text: "forged under the victim's key" },
		);
		const genuine = await encryptGroupMessage(
			dir,
			VICTIM_ID,
			GROUP_ID,
			{ ...victimKey },
			{ text: "the victim's own post" },
		);
		return {
			forged: forged.result.encrypted_payload,
			genuine: genuine.result.encrypted_payload,
		};
	}

	it("test_post_under_a_peers_key_when_read_then_refused_and_ratchet_untouched", async () => {
		const { forged } = await setup();
		expect(victimIndex()).toBe(0);

		const read = decryptGroupMessage(
			dir,
			READER_ID,
			GROUP_ID,
			forged,
			client(),
			MEMBER_ID,
		);

		await expect(read).rejects.toBeInstanceOf(GroupAuthenticityError);
		await expect(read).rejects.toMatchObject({
			verificationStatus: "sender-mismatch",
		});
		expect(victimIndex()).toBe(0);
	});

	it("test_victims_genuine_post_when_a_forgery_was_read_first_then_it_still_opens", async () => {
		const { forged, genuine } = await setup();
		await decryptGroupMessage(
			dir,
			READER_ID,
			GROUP_ID,
			forged,
			client(),
			MEMBER_ID,
		).catch(() => undefined);

		const opened = await decryptGroupMessage(
			dir,
			READER_ID,
			GROUP_ID,
			genuine,
			client(),
			VICTIM_ID,
		);

		expect(JSON.parse(opened.plaintext)).toEqual({
			text: "the victim's own post",
		});
		expect(opened.verified).toBe(true);
		expect(victimIndex()).toBe(1);
	});
});
