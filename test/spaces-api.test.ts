import { describe, expect, it } from "vitest";
import { RineApiError } from "../src/errors.js";
import {
	ENVELOPE_BATCH_MAX,
	RotationRequiredError,
	SpaceLimitError,
	SpaceRefusedError,
	StaleEpochError,
	VersionConflictError,
	getSpaceKeys,
	postEnvelopes,
	postEpoch,
	putEntry,
	type EnvelopeBody,
	type NewEpochBody,
	type WriteVersion,
} from "../src/spaces/index.js";
import { clientFor, fakeFetch, json } from "./files-blob-api-support.js";
import { GROUP_API, groupId } from "./spaces-ring-support.js";

const failing = (status: number, body: Record<string, unknown>) =>
	clientFor(fakeFetch({ [`GET ${GROUP_API}/keys`]: json({ detail: "refused", ...body }, status) }));

describe("space routes: refusals as typed errors", () => {
	it("maps stale_epoch to the epoch the space is at", async () => {
		const error = await getSpaceKeys(failing(409, { error: "stale_epoch", current_epoch: 4 }), groupId).catch((e) => e);
		expect(error).toBeInstanceOf(StaleEpochError);
		expect(error.currentEpoch).toBe(4);
	});

	it("maps rotation_required", async () => {
		const error = await getSpaceKeys(failing(409, { error: "rotation_required", current_epoch: 2 }), groupId).catch((e) => e);
		expect(error).toBeInstanceOf(RotationRequiredError);
		expect(error.currentEpoch).toBe(2);
	});

	it("maps space_limit", async () => {
		const error = await getSpaceKeys(failing(403, { error: "space_limit", limit: 3 }), groupId).catch((e) => e);
		expect(error).toBeInstanceOf(SpaceLimitError);
		expect(error.limit).toBe(3);
	});

	it("maps a plain refusal code and keeps the status", async () => {
		const error = await getSpaceKeys(failing(409, { error: "envelope_exists" }), groupId).catch((e) => e);
		expect(error).toBeInstanceOf(SpaceRefusedError);
		expect(error.refusal).toBe("envelope_exists");
		expect(error.status).toBe(409);
	});

	it("leaves a code that is not a space code as the API error", async () => {
		const error = await getSpaceKeys(failing(500, { error: "boom" }), groupId).catch((e) => e);
		expect(error).toBeInstanceOf(RineApiError);
	});

	it("maps version_conflict on a write to the head to chain from", async () => {
		const path = `${GROUP_API}/entries/${"A".repeat(43)}`;
		const http = clientFor(
			fakeFetch({
				[`PUT ${path}`]: json({ error: "version_conflict", detail: "moved", current_n: 7, current_version_hash: "hh" }, 412),
			}),
		);
		const error = await putEntry(http, groupId, "A".repeat(43), { type: "match", n: 6 }, {} as WriteVersion).catch((e) => e);
		expect(error).toBeInstanceOf(VersionConflictError);
		expect(error.currentN).toBe(7);
		expect(error.currentVersionHash).toBe("hh");
	});
});

describe("space routes: request shapes", () => {
	it("posts an epoch body as given", async () => {
		const fake = fakeFetch({ [`POST ${GROUP_API}/epochs`]: json({}, 201) });
		const body = { epoch: 1, key_commitment: "c", signature: "s", kid: "k", envelope: {} } as unknown as NewEpochBody;
		await postEpoch(clientFor(fake), groupId, body);
		expect(JSON.parse(String(fake.requests[0]!.body))).toEqual(body);
	});

	it("refuses a batch over the limit before sending anything", async () => {
		const fake = fakeFetch({});
		const batch = Array.from({ length: ENVELOPE_BATCH_MAX + 1 }, () => ({}) as EnvelopeBody);
		await expect(postEnvelopes(clientFor(fake), groupId, batch)).rejects.toThrow(/at most 50/);
		expect(fake.requests).toEqual([]);
	});

	it("refuses a group id that is not a uuid", async () => {
		await expect(getSpaceKeys(clientFor(fakeFetch({})), "not-a-uuid")).rejects.toThrow();
	});
});
