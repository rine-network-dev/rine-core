// Turning what a verb means to write into the signed version the server stores: the sealed meta,
// the wrapped file key, the signature over the chain link and the notice that names the version.
import { sha256 } from "@noble/hashes/sha2.js";
import { toBase64Url } from "../crypto/keys.js";
import type { GroupNoticeBody, WriteVersion } from "./space-api-entries-types.js";
import type { ChainLink } from "./space-chain.js";
import { epochSubkeys } from "./space-keys.js";
import { type SpaceMeta, type VersionSlot, sealMeta, wrapFileKey } from "./space-meta.js";
import type { NoticeKind, SpaceNotice } from "./space-notice.js";
import type { SpaceRing } from "./space-ring.js";
import { newestEpochOf } from "./space-ring-open.js";
import type { SpaceSession } from "./space-session.js";
import type { Content } from "./space-view.js";
import { signVersion } from "./space-version.js";

/** What a write means to say: its kind, its meta and, for a version that holds a file, its content. */
export interface Draft {
	kind: NoticeKind;
	meta: SpaceMeta;
	content?: Omit<Content, "cipherSize">;
}

export interface SignedDraft {
	notice: SpaceNotice;
	/** The write body once the sealed notice post is known. */
	body(post: GroupNoticeBody): WriteVersion;
}

/**
 * Signs `draft` as version `link.n` under the newest epoch, which `ring` must hold (the caller
 * checked it). The meta and the file key are sealed under that epoch's subkeys with the version's
 * own binding, so a row moved to another slot or epoch does not open.
 */
export function signDraft(
	session: SpaceSession,
	ring: SpaceRing,
	pathTag: string,
	link: ChainLink,
	draft: Draft,
): SignedDraft {
	const { space, keys, host } = session;
	const keyEpoch = newestEpochOf(keys) as number;
	const slot: VersionSlot = { spaceId: space.space_id, pathTag, n: link.n, keyEpoch };
	const subkeys = epochSubkeys(ring.epochs.get(keyEpoch) as Uint8Array, space.space_id);
	const encMeta = sealMeta(subkeys.metaKey, draft.meta, slot);
	const { content } = draft;
	const signed = signVersion(host.self.signingSeed, {
		spaceId: space.space_id,
		pathTag,
		n: link.n,
		sha256Cipher: content?.sha256Cipher ?? null,
		keyCommit: content?.keyCommit ?? null,
		encMetaSha256: sha256(encMeta),
		keyEpoch,
		prevVersionHash: link.prevVersionHash,
	});
	const versionHash = toBase64Url(signed.versionHash);
	return {
		notice: {
			space_id: space.space_id,
			path_tag: pathTag,
			n: link.n,
			version_hash: versionHash,
			kind: draft.kind,
			...("note" in draft.meta && draft.meta.note !== undefined ? { note: draft.meta.note } : {}),
		},
		body: (post) => ({
			blob_id: content?.blobId ?? null,
			enc_meta: toBase64Url(encMeta),
			wrapped_file_key: content === undefined ? null : toBase64Url(wrapFileKey(subkeys.wrapKey, content.fileKey, slot)),
			key_commit: content === undefined ? null : toBase64Url(content.keyCommit),
			key_epoch: keyEpoch,
			prev_version_hash: link.prevVersionHash === null ? null : toBase64Url(link.prevVersionHash),
			signature: toBase64Url(signed.signature),
			kid: host.self.signingKid,
			notice: post,
		}),
	};
}
