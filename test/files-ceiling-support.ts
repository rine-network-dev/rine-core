// The inline ceiling vector (manifest.json): its shape, and the payload its recipe names.
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii } from "../src/crypto/bytes.js";
import { toBase64Url } from "../src/crypto/keys.js";
import { type AttachmentEntry, fallbackLine } from "../src/files/index.js";

export interface SealedCopy {
	recipient_agent_id: string;
	ephemeral_sk: string;
	kem_msg: string;
	wire_len: number;
	wire_sha256: string;
	b64u_len: number;
}

export interface InlineCeiling {
	recipe: { entries: { name: string; filler_len: number }[]; filler_char: string; media_type: string };
	payload_len: number;
	payload_sha256: string;
	encrypted_payload_limit_b64u: number;
	sender: { agent_id: string; gen: number };
	recipient_agent_id: string;
	group_id: string;
	inner_one_to_one: { len: number; sha256: string };
	inner_group: { len: number; sha256: string };
	hpke_hybrid_v2: { recipient_copy: SealedCopy; self_copy: SealedCopy };
	sender_key_v1: {
		sender_key_id: string;
		chain_key: string;
		message_index: number;
		nonce: string;
		wire_len: number;
		wire_sha256: string;
		b64u_len: number;
	};
	mls_v1: { max_wire_bytes: number; max_framing_overhead: number };
	over_ceiling: { payload_len: number; expect: string };
}

/** The ceiling payload `{text, attachments}` the vector's recipe describes. */
export function ceilingPayload({ recipe }: Pick<InlineCeiling, "recipe">): {
	text: string;
	attachments: AttachmentEntry[];
} {
	const attachments = recipe.entries.map(({ name, filler_len }): AttachmentEntry => {
		const text = recipe.filler_char.repeat(filler_len);
		return {
			kind: "inline",
			name,
			media_type: recipe.media_type,
			size: filler_len,
			sha256_plain: toBase64Url(sha256(ascii(text))),
			text,
		};
	});
	return { text: fallbackLine(attachments), attachments };
}
