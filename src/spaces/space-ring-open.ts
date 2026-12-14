// Getting the ring: reuse the cached one where the server's commitments still vouch for it, else
// open the envelope candidates the server lists. Only a candidate for the newest epoch, sealed to an
// encryption key this agent still holds, is tried; the others are skipped without a word. A tried
// candidate counts only when `openEnvelope` accepts it, which checks the sender's signature, the
// seal, the signed `max_epoch`, the floor, every epoch commitment and the path key commitment: the
// first that passes wins, and nothing a forged or wrong-epoch envelope carries ever reaches the ring.
import { equalBytes } from "../crypto/bytes.js";
import { fromBase64Url, parseSigningKid } from "../crypto/keys.js";
import { rejectEnvelopes } from "./space-api.js";
import type {
	EnvelopeCandidate,
	EpochRead,
	SpaceKeysRead,
} from "./space-api-types.js";
import { openEnvelope } from "./space-envelope-open.js";
import type { EnvelopeContents } from "./space-envelope.js";
import { SpaceEnvelopeError } from "./space-errors.js";
import { keyCommitment } from "./space-keys.js";
import { pathKeyCommitment } from "./space-path-commit.js";
import type { PathKeyAttestation } from "./space-path-commit.js";
import {
	type EncryptionSecrets,
	type RingContext,
	type SpaceRing,
	newestHeld,
	ringFromRecord,
	ringToRecord,
	withEpochs,
} from "./space-ring.js";

/** The most candidates a client tries for one epoch. */
export const CANDIDATES_MAX = 5;

/** The newest epoch the server lists, or undefined for a space with none. */
export function newestEpochOf(keys: SpaceKeysRead): number | undefined {
	return keys.epochs.reduce<number | undefined>(
		(newest, row) => (newest === undefined || row.epoch > newest ? row.epoch : newest),
		undefined,
	);
}

function bytesOf(text: string, refusal: SpaceEnvelopeError): Uint8Array {
	try {
		return fromBase64Url(text);
	} catch {
		throw refusal;
	}
}

function commitmentsOf(keys: SpaceKeysRead): Map<number, Uint8Array> {
	const commitments = new Map<number, Uint8Array>();
	for (const row of keys.epochs) {
		try {
			commitments.set(row.epoch, fromBase64Url(row.key_commitment));
		} catch {
			// A commitment that is not base64url vouches for nothing: its epoch stays unknown.
		}
	}
	return commitments;
}

/** What `max_epoch`'s signature attests, or undefined when the server stored no commitment or its rotator's key is unknown. */
async function attestationFor(
	ctx: RingContext,
	keys: SpaceKeysRead,
	row: EpochRead | undefined,
): Promise<PathKeyAttestation | undefined> {
	if (row === undefined || keys.path_key_commitment === null) return undefined;
	const rotatorSigningPk = await ctx.directory.signingKey(row.rotator_kid, row.created_at);
	if (rotatorSigningPk === undefined) return undefined;
	try {
		return {
			pathKeyCommitment: fromBase64Url(keys.path_key_commitment),
			signature: fromBase64Url(row.signature),
			rotatorSigningPk,
		};
	} catch {
		return undefined;
	}
}

/** The row's `sender_agent_id` must be the agent its kid names: the signature binds the kid, not the row. */
function senderMatchesKid(candidate: EnvelopeCandidate): boolean {
	try {
		const { agentId } = parseSigningKid(candidate.sender_kid);
		return agentId.toLowerCase() === candidate.sender_agent_id.toLowerCase();
	} catch {
		return false;
	}
}

/** Opens one candidate, sealed to a key whose `secrets` this agent holds, or throws the {@link SpaceEnvelopeError} naming the step it failed. */
async function openCandidate(
	ctx: RingContext,
	keys: SpaceKeysRead,
	newest: number,
	commitments: ReadonlyMap<number, Uint8Array>,
	candidate: EnvelopeCandidate,
	secrets: EncryptionSecrets,
): Promise<EnvelopeContents> {
	const badSignature = new SpaceEnvelopeError("bad_signature");
	if (!senderMatchesKid(candidate)) throw badSignature;
	const senderSigningPk = await ctx.directory.signingKey(candidate.sender_kid, candidate.created_at);
	if (senderSigningPk === undefined) throw badSignature;
	return openEnvelope({
		spaceId: ctx.spaceId,
		recipient: { agentId: ctx.self.agentId, ...secrets },
		senderSigningPk,
		sealed: bytesOf(candidate.sealed, new SpaceEnvelopeError("seal_open_failed")),
		signature: bytesOf(candidate.signature, badSignature),
		maxEpoch: candidate.max_epoch,
		floor: keys.my_floor,
		commitmentOf: (epoch) => commitments.get(epoch),
		pathKeyAttestation: await attestationFor(
			ctx,
			keys,
			keys.epochs.find((row) => row.epoch === newest),
		),
	});
}

/**
 * The cached ring, cut down to what the server's commitments still vouch for: an epoch whose key
 * does not hash to its commitment is dropped, and so is the whole ring when its path key does not
 * hash to the stored path key commitment.
 */
function vouchedCache(ctx: RingContext, keys: SpaceKeysRead): SpaceRing | undefined {
	const cached = ringFromRecord(ctx.state.ring(ctx.spaceId));
	if (cached === undefined || keys.path_key_commitment === null) return undefined;
	try {
		const stored = fromBase64Url(keys.path_key_commitment);
		if (!equalBytes(pathKeyCommitment(cached.pathKey, ctx.spaceId), stored)) return undefined;
	} catch {
		return undefined;
	}
	const commitments = commitmentsOf(keys);
	const epochs = new Map(
		[...cached.epochs].filter(([epoch, key]) => {
			const expected = commitments.get(epoch);
			return expected !== undefined && equalBytes(keyCommitment(key, ctx.spaceId, epoch), expected);
		}),
	);
	return { pathKey: cached.pathKey, epochs };
}

/**
 * The ring this agent holds for the space, read against `keys`. When the cache lacks the newest
 * epoch the candidates are tried in order, at most {@link CANDIDATES_MAX}, and the first that opens
 * and verifies is merged in and stored. When every tried candidate fails the server is told so, once
 * per sender, and the seat becomes pending again; the ring then holds only what the cache vouched
 * for. With nothing to try, nobody is told anything: the seat is pending until a member refills it.
 * Returns undefined when the agent holds no key at all.
 */
export async function loadRing(
	ctx: RingContext,
	keys: SpaceKeysRead,
): Promise<SpaceRing | undefined> {
	const newest = newestEpochOf(keys);
	if (newest === undefined) return undefined;
	let ring = vouchedCache(ctx, keys);
	if (ring?.epochs.has(newest)) return ring;
	const commitments = commitmentsOf(keys);
	const tried: EnvelopeCandidate[] = [];
	for (const candidate of keys.my_envelopes.slice(0, CANDIDATES_MAX)) {
		if (candidate.max_epoch !== newest) continue;
		const secrets = ctx.self.encryptionSecrets(candidate.recipient_enc_kid);
		if (secrets === undefined) continue;
		tried.push(candidate);
		try {
			const opened = await openCandidate(ctx, keys, newest, commitments, candidate, secrets);
			ring = withEpochs(
				ring ?? { pathKey: opened.pathKey, epochs: new Map() },
				opened.epochs,
				opened.pathKey,
			);
			ctx.state.storeRing(ctx.spaceId, ringToRecord(ring));
			return ring;
		} catch (error) {
			if (!(error instanceof SpaceEnvelopeError)) throw error;
		}
	}
	await rejectAll(ctx, tried);
	return ring !== undefined && newestHeld(ring) !== undefined ? ring : undefined;
}

/** One reject per sender among the tried candidates (all at the newest epoch), every one of which failed. */
async function rejectAll(
	ctx: RingContext,
	candidates: readonly EnvelopeCandidate[],
): Promise<void> {
	const seen = new Set<string>();
	for (const { max_epoch, sender_agent_id } of candidates) {
		if (seen.has(sender_agent_id)) continue;
		seen.add(sender_agent_id);
		await rejectEnvelopes(ctx.http, ctx.groupId, { max_epoch, sender_agent_id }, ctx);
	}
}
