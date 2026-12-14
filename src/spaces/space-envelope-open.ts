// Reading a key envelope: signature, seal, `max_epoch`, floor, epoch commitments and the path key
// commitment, in the spec's order.
import { equalBytes } from "../crypto/bytes.js";
import { verifyEd25519Strict } from "../crypto/ed25519-strict.js";
import { openHybrid } from "../crypto/hybrid.js";
import { fromBase64Url } from "../crypto/keys.js";
import { parseIntegerJsonBytes } from "../files/integer-json.js";
import { hasExactKeys, isB64u32, isCount, isObject } from "../files/manifest-fields.js";
import {
	type EnvelopeContents,
	type EnvelopeEpochKey,
	envelopeSealContext,
	envelopeSigningInput,
} from "./space-envelope.js";
import { SpaceEnvelopeError } from "./space-errors.js";
import { keyCommitment } from "./space-keys.js";
import {
	type PathKeyAttestation,
	pathKeyAttested,
} from "./space-path-commit.js";

const U32_MAX = 0xffff_ffff;
const BODY_KEYS = ["space_id", "max_epoch", "path_key", "epochs"];
const EPOCH_KEYS = ["epoch", "key"];

export interface OpenEnvelopeInput {
	spaceId: string;
	recipient: { agentId: string; x25519Sk: Uint8Array; mlKemSk: Uint8Array };
	senderSigningPk: Uint8Array;
	sealed: Uint8Array;
	signature: Uint8Array;
	/** The `max_epoch` the server's row (and the signature) states. */
	maxEpoch: number;
	/** The smallest epoch this seat may hold; 0 under `history: full`. */
	floor: number;
	/** The server-held commitment of an epoch, or undefined when it is unknown. */
	commitmentOf: (epoch: number) => Uint8Array | undefined;
	/**
	 * The stored path key commitment with `max_epoch`'s epoch signature and its rotator's signing
	 * key, or undefined when the server returned no commitment or the rotator's key is unknown: an
	 * envelope is then refused, never trusted.
	 */
	pathKeyAttestation: PathKeyAttestation | undefined;
}

const isEpoch = (value: unknown): value is number =>
	isCount(value) && value <= U32_MAX;

function decodeEpochs(list: unknown): EnvelopeEpochKey[] | null {
	if (!Array.isArray(list) || list.length === 0) return null;
	const epochs: EnvelopeEpochKey[] = [];
	for (const entry of list) {
		if (!isObject(entry) || !hasExactKeys(entry, EPOCH_KEYS)) return null;
		if (!isEpoch(entry.epoch) || !isB64u32(entry.key)) return null;
		epochs.push({ epoch: entry.epoch, key: fromBase64Url(entry.key) });
	}
	return epochs;
}

/**
 * The strict envelope body: UTF-8 JSON with no byte order mark, exactly the four members, integer
 * epochs in u32 range and canonical 32-byte keys. Anything else is not an envelope body.
 */
function decodeContents(
	spaceId: string,
	plain: Uint8Array,
): EnvelopeContents | null {
	let body: unknown;
	try {
		body = parseIntegerJsonBytes(plain);
	} catch {
		return null;
	}
	if (!isObject(body) || !hasExactKeys(body, BODY_KEYS)) return null;
	const epochs = decodeEpochs(body.epochs);
	if (
		body.space_id !== spaceId ||
		!isEpoch(body.max_epoch) ||
		!isB64u32(body.path_key) ||
		epochs === null
	) {
		return null;
	}
	return {
		spaceId,
		maxEpoch: body.max_epoch,
		pathKey: fromBase64Url(body.path_key),
		epochs,
	};
}

/**
 * Checks and opens an envelope, in the spec's order: signature, seal and strict body, `max_epoch`,
 * floor, epoch commitments, path key commitment. Each failure is a {@link SpaceEnvelopeError}
 * naming the step.
 */
export function openEnvelope(input: OpenEnvelopeInput): EnvelopeContents {
	const { spaceId, recipient, maxEpoch, floor } = input;
	const signedInput = envelopeSigningInput(
		spaceId,
		recipient.agentId,
		maxEpoch,
		input.sealed,
	);
	if (
		!verifyEd25519Strict(input.senderSigningPk, signedInput, input.signature)
	) {
		throw new SpaceEnvelopeError("bad_signature");
	}
	let plain: Uint8Array;
	try {
		const ctx = envelopeSealContext(spaceId, recipient.agentId, maxEpoch);
		plain = openHybrid(
			recipient.x25519Sk,
			recipient.mlKemSk,
			input.sealed,
			ctx,
		);
	} catch {
		throw new SpaceEnvelopeError("seal_open_failed");
	}
	const contents = decodeContents(spaceId, plain);
	if (contents === null) throw new SpaceEnvelopeError("seal_open_failed");
	const largest = Math.max(...contents.epochs.map((entry) => entry.epoch));
	if (largest !== maxEpoch || contents.maxEpoch !== maxEpoch) {
		throw new SpaceEnvelopeError("max_epoch_mismatch");
	}
	if (contents.epochs.some((entry) => entry.epoch < floor)) {
		throw new SpaceEnvelopeError("epoch_below_floor");
	}
	// One read per epoch: the value the loop checks for `max_epoch` is the one the path key
	// commitment check uses, so a callback that answers differently the second time cannot split them.
	let maxCommitment: Uint8Array | undefined;
	for (const { epoch, key } of contents.epochs) {
		const expected = input.commitmentOf(epoch);
		if (
			expected === undefined ||
			!equalBytes(keyCommitment(key, spaceId, epoch), expected)
		) {
			throw new SpaceEnvelopeError("commitment_mismatch");
		}
		if (epoch === maxEpoch) maxCommitment = expected;
	}
	const attestation = input.pathKeyAttestation;
	if (
		attestation === undefined ||
		maxCommitment === undefined ||
		!pathKeyAttested(
			contents.pathKey,
			spaceId,
			maxEpoch,
			maxCommitment,
			attestation,
		)
	) {
		throw new SpaceEnvelopeError("path_key_mismatch");
	}
	return contents;
}
