// Key envelopes: the space's epoch keys and path key, sealed to one recipient agent and signed by the sender.
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat } from "../crypto/bytes.js";
import { sealHybrid } from "../crypto/hybrid.js";
import type { SealContext } from "../crypto/seal-context.js";
import { toBase64Url } from "../crypto/keys.js";
import { domain, epochBytes, idBytes } from "./space-wire.js";

const ENV_SIG_DOMAIN = domain("rine.v1.space-env-sig");

export interface EnvelopeEpochKey {
	epoch: number;
	key: Uint8Array;
}

/** What an envelope carries: the fixed path key and every epoch key the recipient may hold. */
export interface EnvelopeContents {
	spaceId: string;
	maxEpoch: number;
	pathKey: Uint8Array;
	epochs: EnvelopeEpochKey[];
}

/** The seal context of an envelope: space, recipient and the signed `max_epoch`. */
export function envelopeSealContext(
	spaceId: string,
	recipientAgentId: string,
	maxEpoch: number,
): SealContext {
	return { kind: "SpaceEnvelope", spaceId, recipientAgentId, maxEpoch };
}

/** The JSON plaintext sealed in an envelope, in the key order the vectors pin. */
export function envelopePlaintext(contents: EnvelopeContents): Uint8Array {
	return ascii(
		JSON.stringify({
			space_id: contents.spaceId,
			max_epoch: contents.maxEpoch,
			path_key: toBase64Url(contents.pathKey),
			epochs: contents.epochs.map(({ epoch, key }) => ({
				epoch,
				key: toBase64Url(key),
			})),
		}),
	);
}

/** `"rine.v1.space-env-sig" || 0x00 || space_id || recipient_agent_id || u32(max_epoch) || SHA-256(sealed)`. */
export function envelopeSigningInput(
	spaceId: string,
	recipientAgentId: string,
	maxEpoch: number,
	sealed: Uint8Array,
): Uint8Array {
	return concat(
		ENV_SIG_DOMAIN,
		idBytes(spaceId, "space id"),
		idBytes(recipientAgentId, "recipient agent id"),
		epochBytes(maxEpoch),
		sha256(sealed),
	);
}

export function signEnvelope(
	signingSeed: Uint8Array,
	spaceId: string,
	recipientAgentId: string,
	maxEpoch: number,
	sealed: Uint8Array,
): Uint8Array {
	return ed25519.sign(
		envelopeSigningInput(spaceId, recipientAgentId, maxEpoch, sealed),
		signingSeed,
	);
}

export interface SealedEnvelope {
	sealed: Uint8Array;
	signature: Uint8Array;
}

/** Seals `contents` to the recipient's `hpke-hybrid-v2` keys and signs the result. */
export function sealEnvelope(
	contents: EnvelopeContents,
	recipient: { agentId: string; x25519Pk: Uint8Array; mlKemPk: Uint8Array },
	signingSeed: Uint8Array,
): SealedEnvelope {
	const { spaceId, maxEpoch } = contents;
	const ctx = envelopeSealContext(spaceId, recipient.agentId, maxEpoch);
	const sealed = sealHybrid(
		recipient.x25519Pk,
		recipient.mlKemPk,
		envelopePlaintext(contents),
		ctx,
	);
	return {
		sealed,
		signature: signEnvelope(
			signingSeed,
			spaceId,
			recipient.agentId,
			maxEpoch,
			sealed,
		),
	};
}
