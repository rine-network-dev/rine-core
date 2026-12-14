// A received space notice is kept as a pending claim of its verified sender; a log read settles it.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MessageDecryptResult } from "../src/crypto/message.js";
import { encryptGroupMessage, saveSenderKeyState } from "../src/crypto/index.js";
import { toBase64Url } from "../src/crypto/keys.js";
import { generateSenderKey } from "../src/crypto/sender-keys.js";
import { openInbound } from "../src/inbound-readability.js";
import {
	ConfigDirSpaceState,
	MemorySpaceState,
	SPACE_UPDATE_TYPE,
	type SpaceNotice,
	ingestSpaceNotice,
} from "../src/spaces/index.js";
import { World } from "./crypto/world.js";
import { type Client, clientOf, seeded } from "./spaces-open-support.js";
import { cast } from "./spaces-support.js";
import { groupId } from "./spaces-ring-support.js";
import type { FakeSpaceServer } from "./spaces-open-server.js";

const PATH = "notes/plan.md";

const decrypted = (plaintext: string | undefined, verified = true, senderKid = cast.a.kid): MessageDecryptResult => ({
	plaintext,
	senderKid,
	verified,
	verificationStatus: verified ? "verified" : "unverifiable",
	verifyingKey: null,
});

/** The notice the writer sealed for its latest write, as a decrypted post. */
const noticeOf = (client: Client, over: Partial<SpaceNotice> = {}): MessageDecryptResult =>
	decrypted(JSON.stringify({ ...client.sealed.at(-1), ...over }));

const tagOf = (client: Client): string => (client.sealed.at(-1) as SpaceNotice).path_tag;

/** A reader that has never seen the entry: it holds the ring but no mark. */
function freshReader(server: FakeSpaceServer, writer: Client): Client {
	const state = new MemorySpaceState();
	state.storeRing(server.spaceId, writer.state.ring(server.spaceId) ?? {});
	return clientOf(server, { state });
}

const dropNewest = (server: FakeSpaceServer): void => {
	const [tag, rows] = [...server.entries][0] ?? ["", []];
	server.entries.set(tag, rows.slice(0, -1));
};

describe("ingestSpaceNotice", () => {
	it("keeps a pending notice authored by the verified sender, and never a mark", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const reader = freshReader(server, client);
		expect(ingestSpaceNotice(reader.state, groupId, SPACE_UPDATE_TYPE, noticeOf(client))).toBe(true);
		const sealed = client.sealed.at(-1) as SpaceNotice;
		expect(reader.state.notices(groupId, sealed.path_tag)).toEqual([
			{ n: 2, version_hash: sealed.version_hash, author_kid: cast.a.kid },
		]);
		expect(reader.state.highWater(groupId, sealed.path_tag)).toBeUndefined();
	});

	it("without the notice a truncated listing reads as the older version", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const reader = freshReader(server, client);
		dropNewest(server);
		expect((await reader.space.log(PATH)).versions).toHaveLength(1);
	});

	it("stores the notice under the lower-cased group id", async () => {
		const { server, client } = await seeded(PATH, "a");
		const reader = freshReader(server, client);
		expect(ingestSpaceNotice(reader.state, groupId.toUpperCase(), SPACE_UPDATE_TYPE, noticeOf(client))).toBe(true);
		expect(reader.state.notices(groupId, tagOf(client))).toHaveLength(1);
	});

	it("ignores a notice that names another group's space", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const reader = freshReader(server, client);
		const other = noticeOf(client, { space_id: "11111111-2222-4333-8444-555555555555" });
		expect(ingestSpaceNotice(reader.state, groupId, SPACE_UPDATE_TYPE, other)).toBe(false);
		expect(reader.state.notices(groupId, tagOf(client))).toEqual([]);
	});

	it("takes a notice whose space id differs from the group id only in case", async () => {
		const { client, server } = await seeded(PATH, "a");
		const reader = freshReader(server, client);
		const shouting = noticeOf(client, { space_id: groupId.toUpperCase() });
		expect(ingestSpaceNotice(reader.state, groupId, SPACE_UPDATE_TYPE, shouting)).toBe(true);
	});

	it("ignores a notice whose decrypt is not verified or has no text", async () => {
		const { server, client } = await seeded(PATH, "a", "b");
		const reader = freshReader(server, client);
		const unverified = decrypted(JSON.stringify(client.sealed.at(-1)), false);
		expect(ingestSpaceNotice(reader.state, groupId, SPACE_UPDATE_TYPE, unverified)).toBe(false);
		expect(ingestSpaceNotice(reader.state, groupId, SPACE_UPDATE_TYPE, decrypted(undefined))).toBe(false);
		expect(reader.state.notices(groupId, tagOf(client))).toEqual([]);
	});

	it("ignores a notice at or below the mark the reader already holds", async () => {
		const { client } = await seeded(PATH, "a", "b");
		expect(ingestSpaceNotice(client.state, groupId, SPACE_UPDATE_TYPE, noticeOf(client))).toBe(false);
		expect(client.state.notices(groupId, tagOf(client))).toEqual([]);
	});

	it("keeps the sixteen lowest versions when more notices arrive", async () => {
		const { server, client } = await seeded(PATH, "a");
		const reader = freshReader(server, client);
		for (let n = 17; n >= 1; n -= 1) {
			const hash = toBase64Url(new Uint8Array(32).fill(n));
			ingestSpaceNotice(reader.state, groupId, SPACE_UPDATE_TYPE, noticeOf(client, { n, version_hash: hash }));
		}
		const kept = reader.state.notices(groupId, tagOf(client)).map((notice) => notice.n);
		expect(kept).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
	});

	it("ignores a message of another type", async () => {
		const { server, client } = await seeded(PATH, "a");
		const reader = freshReader(server, client);
		expect(ingestSpaceNotice(reader.state, groupId, "rine.v1.message", noticeOf(client))).toBe(false);
	});

	it.each([
		["not JSON", "{"],
		["not an object", "7"],
		["a version below 1", JSON.stringify({ space_id: groupId, path_tag: "A".repeat(43), n: 0, version_hash: "A".repeat(43) })],
		["a version that is not a whole number", JSON.stringify({ space_id: groupId, path_tag: "A".repeat(43), n: 1.5, version_hash: "A".repeat(43) })],
		["a path tag of the wrong shape", JSON.stringify({ space_id: groupId, path_tag: "short", n: 1, version_hash: "A".repeat(43) })],
		["no version hash", JSON.stringify({ space_id: groupId, path_tag: "A".repeat(43), n: 1 })],
	])("ignores a malformed notice: %s", (_label, plaintext) => {
		const state = new MemorySpaceState();
		expect(ingestSpaceNotice(state, groupId, SPACE_UPDATE_TYPE, decrypted(plaintext))).toBe(false);
		expect(state.notices(groupId, "A".repeat(43))).toEqual([]);
	});
});

describe("openInbound keeps a notice from a group post", () => {
	const READER = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
	const PEER = "b2c3d4e5-f6a7-8901-bcde-f12345678901";
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(join(tmpdir(), "rine-space-notice-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true }));

	it("records a pending notice in the reader's config dir when the post opens verified", async () => {
		const world = new World();
		world.save(dir, world.addAgent({ id: READER }));
		world.save(dir, world.addAgent({ id: PEER }));
		const peerState = generateSenderKey(groupId, PEER);
		saveSenderKeyState(dir, PEER, groupId, [peerState]);
		saveSenderKeyState(dir, READER, groupId, [peerState]);
		const notice: SpaceNotice = {
			space_id: groupId,
			path_tag: toBase64Url(new Uint8Array(32).fill(1)),
			n: 6,
			version_hash: toBase64Url(new Uint8Array(32).fill(2)),
			kind: "write",
		};
		const { result } = await encryptGroupMessage(dir, PEER, groupId, peerState, notice);
		const verdict = await openInbound({
			client: world.client() as never,
			configDir: dir,
			agentId: READER,
			fromAgentId: PEER,
			groupId,
			messageType: SPACE_UPDATE_TYPE,
			encryptedPayload: result.encrypted_payload,
			encryptionVersion: "sender-key-v1",
		});
		expect(verdict.kind).toBe("opened");
		const stored = new ConfigDirSpaceState(dir);
		const author = verdict.kind === "opened" ? verdict.result.senderKid : undefined;
		expect(author).toBeDefined();
		expect(stored.notices(groupId, notice.path_tag)).toEqual([{ n: 6, version_hash: notice.version_hash, author_kid: author }]);
		expect(stored.highWater(groupId, notice.path_tag)).toBeUndefined();
	});
});
