// Filling pending seats: any member that holds the newest epoch seals the ring to the seats the
// server lists as lacking it. Runs after `rotateIfDue`, so a fill never hands out an epoch the
// recipient must not get. Bounded to one batch per call; later calls take the rest.
import { toBase64Url } from "../crypto/keys.js";
import { ENVELOPE_BATCH_MAX, postEnvelopes } from "./space-api.js";
import { SpaceRefusedError } from "./space-api-errors.js";
import type { EnvelopeBody, PendingSeat, SpaceKeysRead } from "./space-api-types.js";
import { sealEnvelope } from "./space-envelope.js";
import { loadRing, newestEpochOf } from "./space-ring-open.js";
import { type RingContext, type SpaceRing, ringContents } from "./space-ring.js";

export interface FillOutcome {
	/** Envelopes the server accepted. */
	sent: number;
	/** Seats left pending because they cannot be sealed to now (keys untrusted or unreachable, or no floor yet). */
	skipped: string[];
}

async function sealFor(
	ctx: RingContext,
	ring: SpaceRing,
	newest: number,
	seat: PendingSeat,
): Promise<EnvelopeBody | undefined> {
	if (seat.floor > newest) return undefined;
	const recipient = await ctx.directory.recipientKeys(seat.agent_id);
	if (recipient === undefined) return undefined;
	const { sealed, signature } = sealEnvelope(
		ringContents(ctx.spaceId, ring, newest, seat.floor),
		{ agentId: seat.agent_id, x25519Pk: recipient.x25519Pk, mlKemPk: recipient.mlKemPk },
		ctx.self.signingSeed,
	);
	return {
		recipient_agent_id: seat.agent_id,
		max_epoch: newest,
		recipient_enc_kid: recipient.kid,
		sealed: toBase64Url(sealed),
		signature: toBase64Url(signature),
		kid: ctx.self.signingKid,
	};
}

/**
 * A batch is all or nothing, so one seat that already holds this sender's envelope would keep every
 * other seat pending on each call. On that refusal the envelopes go one by one and the ones the
 * server already has are skipped, which makes a retry deterministic.
 */
async function postAll(ctx: RingContext, envelopes: readonly EnvelopeBody[]): Promise<number> {
	try {
		await postEnvelopes(ctx.http, ctx.groupId, envelopes, ctx);
		return envelopes.length;
	} catch (error) {
		if (!(error instanceof SpaceRefusedError) || error.refusal !== "envelope_exists") throw error;
	}
	let sent = 0;
	for (const envelope of envelopes) {
		try {
			await postEnvelopes(ctx.http, ctx.groupId, [envelope], ctx);
			sent += 1;
		} catch (error) {
			if (!(error instanceof SpaceRefusedError) || error.refusal !== "envelope_exists") throw error;
		}
	}
	return sent;
}

/** Seals the ring to up to {@link ENVELOPE_BATCH_MAX} of the seats `keys` lists as pending. */
export async function fillPendingEnvelopes(
	ctx: RingContext,
	keys: SpaceKeysRead,
): Promise<FillOutcome> {
	const seats = keys.pending
		.filter((seat) => seat.agent_id !== ctx.self.agentId)
		.slice(0, ENVELOPE_BATCH_MAX);
	const newest = newestEpochOf(keys);
	if (seats.length === 0 || newest === undefined) return { sent: 0, skipped: [] };
	const ring = await loadRing(ctx, keys);
	if (ring === undefined || !ring.epochs.has(newest)) {
		return { sent: 0, skipped: seats.map((seat) => seat.agent_id) };
	}
	const envelopes: EnvelopeBody[] = [];
	const skipped: string[] = [];
	for (const seat of seats) {
		const envelope = await sealFor(ctx, ring, newest, seat).catch(() => undefined);
		if (envelope === undefined) skipped.push(seat.agent_id);
		else envelopes.push(envelope);
	}
	if (envelopes.length === 0) return { sent: 0, skipped };
	return { sent: await postAll(ctx, envelopes), skipped };
}
