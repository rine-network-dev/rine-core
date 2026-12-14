// An agent's view of a fake space: `openSpace` over the in-memory server, with a notice sealer that
// records what it was asked to seal instead of encrypting it.
import type { GroupRead } from "../src/api-types.js";
import {
	MemorySpaceState,
	type NoticeSealer,
	type RingDirectory,
	type RingSelf,
	type Space,
	type SpaceNotice,
	openSpace,
} from "../src/spaces/index.js";
import { FakeSpaceServer } from "./spaces-open-server.js";
import { directoryOf, groupId, self } from "./spaces-ring-support.js";
import { cast } from "./spaces-support.js";

export interface Client {
	space: Space;
	state: MemorySpaceState;
	/** The notices this client sealed, in order. */
	sealed: SpaceNotice[];
}

export const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
export const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

export function clientOf(
	server: FakeSpaceServer,
	options: { state?: MemorySpaceState; directory?: RingDirectory; self?: RingSelf } = {},
): Client {
	const sealed: SpaceNotice[] = [];
	const sealNotice: NoticeSealer = async (notice, send) => {
		sealed.push(notice);
		return send({ type: "rine.v1.space_update", encrypted_payload: "stub" });
	};
	const state = options.state ?? new MemorySpaceState();
	const space = openSpace(server.http, groupId, {
		configDir: "unused",
		agentId: cast.a.id,
		group: { id: groupId, handle: "#team@rine.network" } as GroupRead,
		state,
		self: options.self ?? self,
		directory: options.directory ?? directoryOf(),
		sealNotice,
		fetch: server.fetch,
	});
	return { space, state, sealed };
}

/** A server with a space created and `path` written once per entry of `contents`, by a fresh client. */
export async function seeded(path: string, ...contents: string[]): Promise<{ server: FakeSpaceServer; client: Client }> {
	const server = new FakeSpaceServer();
	const client = clientOf(server);
	await client.space.create();
	for (const text of contents) await client.space.put(path, bytesOf(text));
	return { server, client };
}

export const putCount = (server: FakeSpaceServer): number =>
	server.requests.filter((request) => request.method === "PUT" && request.url.includes("/space/entries/")).length;
