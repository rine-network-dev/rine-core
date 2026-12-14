import { describe, expect, it } from "vitest";
import { fromBase64Url } from "../src/crypto/keys.js";
import {
	CANDIDATES_MAX,
	type EnvelopeBody,
	type PendingSeat,
	type NewEpochBody,
	fillPendingEnvelopes,
	keyCommitment,
	loadRing,
	openEnvelope,
	pathKeyCommitment,
	rotateIfDue,
	signEpoch,
} from "../src/spaces/index.js";
import { json } from "./files-blob-api-support.js";
import {
	GROUP_API,
	candidate,
	directoryOf,
	epochKey,
	harness,
	honestKeys,
	keysRead,
	pathKey,
	rejectCalls,
	self,
	spaceId,
} from "./spaces-ring-support.js";
import { cast, hexOf } from "./spaces-support.js";

const REJECT = `POST ${GROUP_API}/keys/envelopes/reject`;
const bodyOf = <T>(request: { body: unknown }): T => JSON.parse(String(request.body)) as T;
const heldEpochs = (ring: { epochs: ReadonlyMap<number, Uint8Array> } | undefined) =>
	[...(ring?.epochs.keys() ?? [])].sort((a, b) => a - b);

describe("loadRing: which envelope the ring is built from", () => {
	it("opens the first candidate that passes and keeps the ring", async () => {
		const { ctx, fake, state } = harness({});
		const keys = keysRead(1, { my_envelopes: [candidate(cast.b, 1), candidate(cast.c, 1)] });
		const ring = await loadRing(ctx, keys);
		expect(heldEpochs(ring)).toEqual([0, 1]);
		expect(hexOf(ring!.pathKey)).toBe(hexOf(pathKey));
		expect(state.ring(spaceId)).toBeDefined();
		expect(fake.requests).toEqual([]);
	});

	it("skips an envelope signed by another key and takes the next valid one", async () => {
		const { ctx, fake } = harness({});
		const forged = candidate(cast.b, 1, { signer: cast.c });
		const ring = await loadRing(ctx, keysRead(1, { my_envelopes: [forged, candidate(cast.c, 1)] }));
		expect(heldEpochs(ring)).toEqual([0, 1]);
		expect(fake.requests).toEqual([]);
	});

	it("never takes keys from a forged envelope, and tells the server the seat holds no usable one", async () => {
		const { ctx, state, fake } = harness({ [REJECT]: json({}) });
		const forged = candidate(cast.b, 1, { signer: cast.c });
		expect(await loadRing(ctx, keysRead(1, { my_envelopes: [forged] }))).toBeUndefined();
		expect(state.ring(spaceId)).toBeUndefined();
		expect(rejectCalls(fake).map((r) => JSON.parse(String(r.body)))).toEqual([
			{ max_epoch: 1, sender_agent_id: cast.b.id },
		]);
	});

	it("neither opens nor rejects an honest envelope for an older epoch: the seat is just pending", async () => {
		const { ctx, state, fake } = harness({});
		const older = candidate(cast.b, 0);
		expect(await loadRing(ctx, keysRead(1, { my_envelopes: [older] }))).toBeUndefined();
		expect(state.ring(spaceId)).toBeUndefined();
		expect(fake.requests).toEqual([]);
	});

	it("takes the envelope at the newest epoch from among older ones, and rejects nothing", async () => {
		const { ctx, fake } = harness({});
		const ring = await loadRing(ctx, keysRead(1, { my_envelopes: [candidate(cast.b, 0), candidate(cast.c, 1)] }));
		expect(heldEpochs(ring)).toEqual([0, 1]);
		expect(fake.requests).toEqual([]);
	});

	it("rejects a failed newest-epoch envelope but never an older one beside it", async () => {
		const { ctx, fake } = harness({ [REJECT]: json({}) });
		const forged = candidate(cast.b, 1, { signer: cast.c });
		await loadRing(ctx, keysRead(1, { my_envelopes: [candidate(cast.c, 0), forged] }));
		expect(rejectCalls(fake).map((r) => JSON.parse(String(r.body)))).toEqual([
			{ max_epoch: 1, sender_agent_id: cast.b.id },
		]);
	});

	it("skips an envelope sealed to a key this agent no longer holds: no open, no reject", async () => {
		const { ctx, state, fake } = harness({});
		const retired = { ...candidate(cast.b, 1), recipient_enc_kid: "retired-enc-kid" };
		expect(await loadRing(ctx, keysRead(1, { my_envelopes: [retired] }))).toBeUndefined();
		expect(state.ring(spaceId)).toBeUndefined();
		expect(fake.requests).toEqual([]);
	});

	it("opens a later candidate sealed to a held key past one it cannot open", async () => {
		const { ctx, fake } = harness({});
		const retired = { ...candidate(cast.b, 1), recipient_enc_kid: "retired-enc-kid" };
		const ring = await loadRing(ctx, keysRead(1, { my_envelopes: [retired, candidate(cast.c, 1)] }));
		expect(heldEpochs(ring)).toEqual([0, 1]);
		expect(fake.requests).toEqual([]);
	});

	it("refuses an envelope whose signed epoch differs from the one the row claims", async () => {
		const { ctx, state } = harness({ [REJECT]: json({}) });
		const replayed = candidate(cast.b, 1, { signedEpoch: 0, keys: honestKeys(0) });
		expect(await loadRing(ctx, keysRead(1, { my_envelopes: [replayed] }))).toBeUndefined();
		expect(state.ring(spaceId)).toBeUndefined();
	});

	it("refuses an envelope carrying a key that does not match its commitment", async () => {
		const { ctx, state } = harness({ [REJECT]: json({}) });
		const keys = honestKeys(1);
		keys.set(1, new Uint8Array(32).fill(1));
		const wrong = candidate(cast.b, 1, { keys });
		expect(await loadRing(ctx, keysRead(1, { my_envelopes: [wrong] }))).toBeUndefined();
		expect(state.ring(spaceId)).toBeUndefined();
	});

	it("tries at most five candidates, and rejects once per sender and epoch", async () => {
		const { ctx, fake } = harness({ [REJECT]: json({}) });
		const bad = Array.from({ length: CANDIDATES_MAX }, () => candidate(cast.b, 1, { signer: cast.c }));
		const sixthIsValid = [...bad, candidate(cast.c, 1)];
		expect(await loadRing(ctx, keysRead(1, { my_envelopes: sixthIsValid }))).toBeUndefined();
		expect(rejectCalls(fake)).toHaveLength(1);
	});

	it("does not reject on a transport failure", async () => {
		const { ctx, fake } = harness({});
		const keys = keysRead(1, { my_envelopes: [candidate(cast.b, 1)] });
		const offline = { ...ctx, directory: { ...ctx.directory, signingKey: async () => { throw new Error("down"); } } };
		await expect(loadRing(offline, keys)).rejects.toThrow("down");
		expect(fake.requests).toEqual([]);
	});

	it("reuses a cached ring the commitments vouch for, without opening anything", async () => {
		const { ctx, state, fake } = harness({});
		await loadRing(ctx, keysRead(1, { my_envelopes: [candidate(cast.b, 1)] }));
		const ring = await loadRing(ctx, keysRead(1));
		expect(heldEpochs(ring)).toEqual([0, 1]);
		expect(state.ring(spaceId)).toBeDefined();
		expect(fake.requests).toEqual([]);
	});

	it("drops a cached epoch whose key no longer matches the server's commitment", async () => {
		const { ctx } = harness({ [REJECT]: json({}) });
		await loadRing(ctx, keysRead(1, { my_envelopes: [candidate(cast.b, 1)] }));
		const tampered = keysRead(1);
		tampered.epochs[1]!.key_commitment = keysRead(0).epochs[0]!.key_commitment;
		expect(heldEpochs(await loadRing(ctx, tampered))).toEqual([0]);
	});
});

describe("rotateIfDue", () => {
	const holding = async (newest: number, answers: Parameters<typeof harness>[0]) => {
		const h = harness(answers);
		await loadRing(h.ctx, keysRead(newest, { my_envelopes: [candidate(cast.b, newest)] }));
		return h;
	};

	it("does nothing when no rotation is due", async () => {
		const { ctx, fake } = await holding(0, {});
		const keys = keysRead(0);
		expect(await rotateIfDue(ctx, keys)).toBe(keys);
		expect(fake.requests).toEqual([]);
	});

	it("posts the next epoch's commitment, a signature over it and path key commitment, and its own envelope", async () => {
		const next = keysRead(1);
		const { ctx, fake, state } = await holding(0, {
			[`POST ${GROUP_API}/epochs`]: json({}, 201),
			[`GET ${GROUP_API}/keys`]: json(next),
		});
		const result = await rotateIfDue(ctx, keysRead(0, { rotation_due: true }));
		expect(result).toEqual(next);
		const posted = bodyOf<NewEpochBody>(fake.requests[0]!);
		expect(posted.epoch).toBe(1);
		expect(posted.kid).toBe(self.signingKid);
		const commitment = fromBase64Url(posted.key_commitment);
		const pathCommitment = pathKeyCommitment(pathKey, spaceId);
		expect(hexOf(fromBase64Url(posted.signature))).toBe(
			hexOf(signEpoch(self.signingSeed, spaceId, 1, commitment, pathCommitment)),
		);
		const opened = openEnvelope({
			spaceId,
			recipient: { agentId: self.agentId, x25519Sk: cast.a.x25519Sk, mlKemSk: cast.a.mlKemSk },
			senderSigningPk: cast.a.edPk,
			sealed: fromBase64Url(posted.envelope.sealed),
			signature: fromBase64Url(posted.envelope.signature),
			maxEpoch: 1,
			floor: 0,
			commitmentOf: (epoch) => (epoch === 1 ? commitment : keyCommitment(epochKey(epoch), spaceId, epoch)),
			pathKeyAttestation: {
				pathKeyCommitment: pathCommitment,
				signature: fromBase64Url(posted.signature),
				rotatorSigningPk: cast.a.edPk,
			},
		});
		expect(opened.epochs.map((e) => e.epoch)).toEqual([0, 1]);
		expect(hexOf(opened.epochs[0]!.key)).toBe(hexOf(epochKey(0)));
		expect(heldEpochs(ringOf(state.ring(spaceId)))).toEqual([0, 1]);
	});

	it("does not rotate from a ring that lacks the newest epoch", async () => {
		const { ctx, fake } = await holding(0, {});
		const keys = keysRead(1, { rotation_due: true });
		expect(await rotateIfDue(ctx, keys)).toBe(keys);
		expect(fake.requests).toEqual([]);
	});

	it("loses a race to a concurrent rotation, refetches and rotates once more", async () => {
		const posts: number[] = [];
		const afterRace = keysRead(1, {
			rotation_due: true,
			my_envelopes: [candidate(cast.b, 1)],
		});
		const { ctx, fake } = await holding(0, {
			[`POST ${GROUP_API}/epochs`]: (request) => {
				posts.push(bodyOf<NewEpochBody>(request).epoch);
				return posts.length === 1
					? json({ error: "stale_epoch", detail: "moved", current_epoch: 1 }, 409)
					: json({}, 201);
			},
			[`GET ${GROUP_API}/keys`]: () => json(posts.length === 1 ? afterRace : keysRead(2)),
		});
		const result = await rotateIfDue(ctx, keysRead(0, { rotation_due: true }));
		expect(posts).toEqual([1, 2]);
		expect(result.epochs).toHaveLength(3);
		expect(fake.requests.filter((r) => r.method === "POST")).toHaveLength(2);
	});
});

function ringOf(record: Record<string, unknown> | undefined) {
	const epochs = (record?.epochs as { epoch: number; key: string }[] | undefined) ?? [];
	return { epochs: new Map(epochs.map((e) => [e.epoch, fromBase64Url(e.key)])) };
}

describe("fillPendingEnvelopes", () => {
	const seat = (agent_id: string, floor = 0): PendingSeat => ({
		agent_id,
		have_epoch: null,
		floor,
		stale_enc_kid: false,
	});
	const ENVELOPES = `POST ${GROUP_API}/keys/envelopes`;
	const holding = async (answers: Parameters<typeof harness>[0], directory = directoryOf()) => {
		const h = harness(answers, directory);
		await loadRing(h.ctx, keysRead(2, { my_envelopes: [candidate(cast.b, 2)] }));
		return h;
	};

	it("seals the ring from each seat's floor to the other seats in one post, never to itself", async () => {
		const { ctx, fake } = await holding({ [ENVELOPES]: json({}, 201) });
		const outcome = await fillPendingEnvelopes(
			ctx,
			keysRead(2, { pending: [seat(cast.a.id), seat(cast.b.id), seat(cast.c.id, 1)] }),
		);
		expect(outcome).toEqual({ sent: 2, skipped: [] });
		expect(fake.requests).toHaveLength(1);
		const { envelopes } = bodyOf<{ envelopes: EnvelopeBody[] }>(fake.requests[0]!);
		expect(envelopes.map((e) => e.recipient_agent_id)).toEqual([cast.b.id, cast.c.id]);
		for (const [envelope, recipient, floor] of [
			[envelopes[0]!, cast.b, 0],
			[envelopes[1]!, cast.c, 1],
		] as const) {
			const opened = openEnvelope({
				spaceId,
				recipient: { agentId: recipient.id, x25519Sk: recipient.x25519Sk, mlKemSk: recipient.mlKemSk },
				senderSigningPk: cast.a.edPk,
				sealed: fromBase64Url(envelope.sealed),
				signature: fromBase64Url(envelope.signature),
				maxEpoch: 2,
				floor,
				commitmentOf: (epoch) => keyCommitment(epochKey(epoch), spaceId, epoch),
				pathKeyAttestation: keysAttestation(),
			});
			expect(opened.epochs.map((e) => e.epoch)).toEqual([0, 1, 2].filter((e) => e >= floor));
		}
	});

	it("posts at most fifty seats per call and leaves the rest for the next", async () => {
		const { ctx, fake } = await holding({ [ENVELOPES]: json({}, 201) });
		const seats = Array.from({ length: 60 }, (_, i) => seat(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`));
		const outcome = await fillPendingEnvelopes(ctx, keysRead(2, { pending: seats }));
		expect(outcome.sent).toBe(50);
		expect(bodyOf<{ envelopes: unknown[] }>(fake.requests[0]!).envelopes).toHaveLength(50);
	});

	it("falls back to single posts when one seat already has this sender's envelope", async () => {
		const { ctx, fake } = await holding({
			[ENVELOPES]: (request) => {
				const { envelopes } = bodyOf<{ envelopes: EnvelopeBody[] }>(request);
				const exists = envelopes.length > 1 || envelopes[0]!.recipient_agent_id === cast.b.id;
				return exists ? json({ error: "envelope_exists", detail: "have" }, 409) : json({}, 201);
			},
		});
		const outcome = await fillPendingEnvelopes(ctx, keysRead(2, { pending: [seat(cast.b.id), seat(cast.c.id)] }));
		expect(outcome.sent).toBe(1);
		expect(fake.requests).toHaveLength(3);
	});

	it("leaves a seat pending whose keys cannot be trusted", async () => {
		const untrusted = { ...directoryOf(), recipientKeys: async () => undefined };
		const { ctx, fake } = await holding({}, untrusted);
		const outcome = await fillPendingEnvelopes(ctx, keysRead(2, { pending: [seat(cast.b.id)] }));
		expect(outcome).toEqual({ sent: 0, skipped: [cast.b.id] });
		expect(fake.requests).toEqual([]);
	});

	it("posts nothing when this agent holds no key for the newest epoch", async () => {
		const { ctx, fake } = harness({});
		const outcome = await fillPendingEnvelopes(ctx, keysRead(2, { pending: [seat(cast.b.id)] }));
		expect(outcome).toEqual({ sent: 0, skipped: [cast.b.id] });
		expect(fake.requests).toEqual([]);
	});
});

function keysAttestation() {
	const read = keysRead(2);
	return {
		pathKeyCommitment: fromBase64Url(read.path_key_commitment!),
		signature: fromBase64Url(read.epochs[2]!.signature),
		rotatorSigningPk: cast.b.edPk,
	};
}

