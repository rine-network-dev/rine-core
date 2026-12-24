/**
 * The seal scope, driven against the REAL native core: only the server is faked.
 *
 * The control is the tree of the handle the seal itself opens, so the load-bearing
 * cases add a member after the allowed set was read: between a caller's own look at
 * the group and the seal (`encryptMlsGroupMessage`), and inside the send's pre-seal
 * sync (`sealAndPostMlsGroupMessage`). A check made before that sync would pass both.
 */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/mls-escrow-key.js", async () =>
	(await import("./mls-escrow-harness.js")).escrowKeyModule(),
);
vi.mock("../src/crypto/mls-api.js", async () => {
	const actual = await vi.importActual<typeof import("../src/crypto/mls-api.js")>(
		"../src/crypto/mls-api.js",
	);
	return {
		...actual,
		uploadKeyPackages: vi.fn(async (_c: unknown, _a: unknown, p: string[]) => ({ stored: p.length })),
		claimKeyPackagesBatch: vi.fn(),
		mlsCommit: vi.fn(async (_c: unknown, _g: unknown, body: { epoch?: number }) => ({
			epoch: body.epoch ?? null,
			delivered_to: 1,
		})),
		mlsAck: vi.fn(async () => ({ confirmed: true, acks: 1, needed: 1 })),
		fetchHandshakes: vi.fn(async () => ({ handshakes: [] })),
	};
});
const sync = vi.hoisted(() => ({ onSync: vi.fn(async () => {}) }));
vi.mock("../src/mls-ops-sync.js", () => ({ syncMlsGroup: async () => sync.onSync() }));
vi.mock("../src/mls-ops-join.js", () => ({ processMlsWelcomes: async () => {} }));
vi.mock("../src/mls-escrow-send.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/mls-escrow-send.js")>()),
	prepareEscrowForSend: async () => "fp-one",
}));

import { claimKeyPackagesBatch, mlsToBase64 } from "../src/crypto/mls-api.js";
import { mlsGroupIdBytes, openMlsClient } from "../src/crypto/mls.js";
import { encryptMlsGroupMessage } from "../src/message-mls.js";
import { addMlsGroupMembers } from "../src/mls-ops.js";
import { sealAndPostMlsGroupMessage } from "../src/mls-group-send.js";
import { MlsMembersChanged } from "../src/mls-seal-scope.js";
import { World } from "./crypto/world.js";

const SELF_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const GROUP_ID = "c3d4e5f6-a7b8-9012-cdef-123456789012";

let dir: string;
let world: World;
/** Who `GET /groups/{id}/members` reports: the peers the admitter treats as entitled. */
let members: string[];
let client: never;

function agent(): string {
	const created = world.addAgent();
	world.save(dir, created);
	members.push(created.id);
	return created.id;
}

/** Seat `ids` in the group's ratchet tree for real (a commit the stub server accepts). */
async function seat(ids: string[]): Promise<void> {
	await addMlsGroupMembers(dir, SELF_ID, GROUP_ID, ids, client);
}

beforeEach(() => {
	dir = fs.mkdtempSync(join(tmpdir(), "rine-seal-scope-"));
	world = new World();
	vi.clearAllMocks();
	members = [SELF_ID];
	sync.onSync.mockImplementation(async () => {});
	world.save(dir, world.addAgent({ id: SELF_ID }));
	vi.mocked(claimKeyPackagesBatch).mockImplementation(async (_c, ids) => ({
		claims: ids.map((agent_id) => ({
			agent_id,
			packages: [mlsToBase64(openMlsClient(dir, agent_id).generateKeyPackage())],
		})),
	}));
	client = {
		put: vi.fn(async () => ({})),
		get: vi.fn(async (path: string, params?: Record<string, string>) => {
			if (path === "/agents/keys") {
				const keys: Record<string, unknown> = {};
				for (const id of String(params?.ids).split(",")) {
					const gens = world.agents.get(id);
					if (gens?.length) keys[id] = gens.reduce((a, b) => (b.gen > a.gen ? b : a)).response;
				}
				return { keys };
			}
			if (path === `/groups/${GROUP_ID}/members`) {
				return { items: members.map((agent_id) => ({ agent_id })) };
			}
			if (path === `/groups/${GROUP_ID}/requests`) return { items: [] };
			throw new Error(`unexpected GET ${path}`);
		}),
	} as never;
	openMlsClient(dir, SELF_ID).createGroup(mlsGroupIdBytes(GROUP_ID)).save();
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("encryptMlsGroupMessage allowedMembers", () => {
	it("seals when every other leaf is allowed, whatever the case of the ids", async () => {
		const a = agent();
		await seat([a]);
		const sealed = await encryptMlsGroupMessage(dir, SELF_ID, GROUP_ID, { text: "hi" }, {
			allowedMembers: [a.toUpperCase()],
		});
		expect(sealed.encryption_version).toBe("mls-v1");
	});

	it("refuses a member added after the allowed set was read, and advances nothing", async () => {
		const a = agent();
		await seat([a]);
		await seat([agent()]);
		await expect(
			encryptMlsGroupMessage(dir, SELF_ID, GROUP_ID, { text: "hi" }, { allowedMembers: [a] }),
		).rejects.toBeInstanceOf(MlsMembersChanged);
		await expect(
			encryptMlsGroupMessage(dir, SELF_ID, GROUP_ID, { text: "hi" }),
		).resolves.toHaveProperty("encrypted_payload");
	});

	it("refuses when the allowed set is empty and the tree holds anyone", async () => {
		await seat([agent()]);
		await expect(
			encryptMlsGroupMessage(dir, SELF_ID, GROUP_ID, { text: "hi" }, { allowedMembers: [] }),
		).rejects.toBeInstanceOf(MlsMembersChanged);
	});
});

describe("sealAndPostMlsGroupMessage allowedMembers", () => {
	const actor = () => ({ configDir: dir, agentId: SELF_ID, client });

	it("posts when the tree stays inside the allowed set", async () => {
		const a = agent();
		await seat([a]);
		const post = vi.fn(async () => ({ id: "m1" }));
		await sealAndPostMlsGroupMessage(actor(), GROUP_ID, { text: "hi" }, post, { allowedMembers: [a] });
		expect(post).toHaveBeenCalledTimes(1);
	});

	it("posts nothing when a member joins during the pre-seal sync", async () => {
		const a = agent();
		await seat([a]);
		const joiner = agent();
		sync.onSync.mockImplementation(async () => seat([joiner]));
		const post = vi.fn(async () => ({ id: "m1" }));
		await expect(
			sealAndPostMlsGroupMessage(actor(), GROUP_ID, { text: "hi" }, post, { allowedMembers: [a] }),
		).rejects.toBeInstanceOf(MlsMembersChanged);
		expect(post).not.toHaveBeenCalled();
	});

	it("without options changes nothing", async () => {
		await seat([agent()]);
		const post = vi.fn(async () => ({ id: "m1" }));
		await sealAndPostMlsGroupMessage(actor(), GROUP_ID, { text: "hi" }, post);
		expect(post).toHaveBeenCalledTimes(1);
	});
});
