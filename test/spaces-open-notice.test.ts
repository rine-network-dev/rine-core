// The notice is sealed in the group's own mode: sender-key for an open group, MLS once the group runs it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRead } from "../src/api-types.js";
import { MlsInitInFlightError } from "../src/crypto/mls-init-in-flight.js";
import { HttpClient } from "../src/http.js";
import { SPACE_UPDATE_TYPE, type SpaceNotice, groupNoticeSealer } from "../src/spaces/index.js";

const sender = vi.hoisted(() => ({
	getOrCreateSenderKey: vi.fn(),
	encryptGroupMessage: vi.fn(),
	sealAndPostMlsGroupMessage: vi.fn(),
	assertNoMlsDowngrade: vi.fn(),
}));

vi.mock("../src/sender-key-ops.js", () => ({ getOrCreateSenderKey: sender.getOrCreateSenderKey }));
vi.mock("../src/crypto/sender-key-seal.js", () => ({ encryptGroupMessage: sender.encryptGroupMessage }));
vi.mock("../src/mls-group-send.js", () => ({ sealAndPostMlsGroupMessage: sender.sealAndPostMlsGroupMessage }));
vi.mock("../src/crypto/mls-downgrade.js", () => ({ assertNoMlsDowngrade: sender.assertNoMlsDowngrade }));

const notice: SpaceNotice = { space_id: "s", path_tag: "t", n: 3, version_hash: "h", kind: "write" };
const http = new HttpClient({ apiUrl: "https://api.test", tokenFn: async () => "t", fetch: vi.fn() as unknown as typeof fetch });

const group = (fields: Partial<GroupRead>): GroupRead =>
	({ id: "g1", handle: "#team@rine.network", ...fields }) as GroupRead;

const sealerFor = (row: GroupRead) => groupNoticeSealer({ http, configDir: "/cfg", agentId: "agent-a", group: row });

beforeEach(() => {
	vi.clearAllMocks();
	sender.getOrCreateSenderKey.mockResolvedValue({ state: { chain: 1 }, groupId: "g1" });
	sender.encryptGroupMessage.mockResolvedValue({ result: { encrypted_payload: "sk-sealed", sender_key_id: "k1" } });
	sender.sealAndPostMlsGroupMessage.mockImplementation(async (_actor, _group, _payload, post) =>
		post({ encrypted_payload: "mls-sealed", encryption_version: "mls-v1" }),
	);
});

describe("groupNoticeSealer", () => {
	it("seals under the sender key in a group that does not run MLS", async () => {
		const sent = await sealerFor(group({ mls_group_id: null }))(notice, async (post) => post);
		expect(sender.encryptGroupMessage).toHaveBeenCalledWith("/cfg", "agent-a", "g1", { chain: 1 }, notice);
		expect(sender.sealAndPostMlsGroupMessage).not.toHaveBeenCalled();
		expect(sent).toEqual({ to_handle: "#team@rine.network", type: SPACE_UPDATE_TYPE, encrypted_payload: "sk-sealed", sender_key_id: "k1" });
	});

	it("seals under MLS in a group that runs it", async () => {
		const sent = await sealerFor(group({ mls_group_id: "mls-1" }))(notice, async (post) => post);
		expect(sender.sealAndPostMlsGroupMessage).toHaveBeenCalledOnce();
		expect(sender.sealAndPostMlsGroupMessage.mock.calls[0]?.[2]).toEqual(notice);
		expect(sender.encryptGroupMessage).not.toHaveBeenCalled();
		expect(sent).toMatchObject({ type: SPACE_UPDATE_TYPE, encryption_version: "mls-v1" });
	});

	it("never falls back to the sender key while MLS is initialising", async () => {
		const pending = sealerFor(group({ mls_group_id: null, mls_pending: true }));
		await expect(pending(notice, async (post) => post)).rejects.toBeInstanceOf(MlsInitInFlightError);
		expect(sender.getOrCreateSenderKey).not.toHaveBeenCalled();
		expect(sender.encryptGroupMessage).not.toHaveBeenCalled();
	});

	it("runs the downgrade and posting guards before any key is used", async () => {
		const refused = sealerFor(group({ posting_refused: "foreign_open_group" }));
		await expect(refused(notice, async (post) => post)).rejects.toThrow();
		expect(sender.assertNoMlsDowngrade).toHaveBeenCalledWith("/cfg", "agent-a", "g1", false);
		expect(sender.getOrCreateSenderKey).not.toHaveBeenCalled();
	});
});
