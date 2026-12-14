// Reading the attachments of a decrypted message: the manifest is the `attachments` member of the
// signed, sealed payload, validated whole. A manifest that fails is reported as malformed and none
// of its entries are shown; the rest of the payload stays readable.
import type { ManifestRefusal } from "../errors-files-reader.js";
import type { MessageBlobRef } from "./blob-types.js";
import { parseIntegerJson } from "./integer-json.js";
import { type ValidatedEntry, validateManifest } from "./manifest.js";

/**
 * The most attachments a reader accepts on one message: the highest per-message count of any tier.
 * A reader that took fewer would call a message the server let through malformed.
 */
export const RECEIVE_ATTACHMENT_LIMIT = 20;

export interface MalformedAttachments {
	reason: ManifestRefusal;
	/** The entry the first failing check was on; absent for a whole-array refusal. */
	index?: number;
}

export interface ReceivedManifest {
	/** Passes straight to `readAttachment`. Empty when the message has none or its manifest is malformed. */
	attachments: ValidatedEntry[];
	malformed: MalformedAttachments | null;
}

const none = (): ReceivedManifest => ({ attachments: [], malformed: null });

/**
 * The attachments a decrypted payload carries, or why its manifest is malformed. `blobs` is the
 * message's own list from the server: a blob entry whose id is not in it comes back with
 * `granted: false`; without the list (a streamed frame) every grant stays unknown. A payload that
 * is not a JSON object, or has no `attachments` member, has no attachments and is not malformed.
 */
export function attachmentsFromPlaintext(
	plaintext: string | null | undefined,
	blobs?: readonly Pick<MessageBlobRef, "blob_id">[],
): ReceivedManifest {
	if (!plaintext) return none();
	let payload: unknown;
	try {
		payload = parseIntegerJson(plaintext);
	} catch {
		return none();
	}
	return attachmentsFromPayload(payload, blobs);
}

/** {@link attachmentsFromPlaintext} for a payload that has already been parsed. */
export function attachmentsFromPayload(
	payload: unknown,
	blobs?: readonly Pick<MessageBlobRef, "blob_id">[],
): ReceivedManifest {
	if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return none();
	if (!Object.hasOwn(payload, "attachments")) return none();
	const verdict = validateManifest((payload as { attachments: unknown }).attachments, {
		limit: RECEIVE_ATTACHMENT_LIMIT,
		blobIds: blobs?.map((blob) => blob.blob_id),
	});
	if (!verdict.valid) {
		return { attachments: [], malformed: { reason: verdict.reason, ...(verdict.index === undefined ? {} : { index: verdict.index }) } };
	}
	return { attachments: verdict.entries, malformed: null };
}
