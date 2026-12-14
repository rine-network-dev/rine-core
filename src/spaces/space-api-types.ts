// The wire shapes of the space routes (agent side). Byte fields are unpadded base64url strings.

/** How much key history a joiner gets: every retained epoch, or only those from its join on. */
export type SpaceHistory = "full" | "from_join";

/** An envelope as the create and epoch routes carry the sender's own. */
export interface OwnEnvelopeBody {
	sealed: string;
	signature: string;
	kid: string;
	max_epoch: number;
	recipient_enc_kid: string;
}

/** One envelope of a fill batch. */
export interface EnvelopeBody {
	recipient_agent_id: string;
	max_epoch: number;
	recipient_enc_kid: string;
	sealed: string;
	signature: string;
	kid: string;
}

export interface EpochBody {
	key_commitment: string;
	signature: string;
	kid: string;
}

export interface CreateSpaceBody {
	history: SpaceHistory;
	epoch: EpochBody;
	path_key_commitment: string;
	envelope: OwnEnvelopeBody;
}

export interface NewEpochBody extends EpochBody {
	epoch: number;
	envelope: OwnEnvelopeBody;
}

export interface SpaceRead {
	space_id: string;
	group_id: string;
	history: SpaceHistory;
	key_epoch: number;
	state: string;
	last_write_at: string | null;
	pinned: boolean;
	pinned_since: string | null;
	expires_at: string | null;
	bytes: number;
	entries: number;
	rotation_due: boolean;
}

/** One epoch of the space: the commitment to its key and the rotator's signature over it. */
export interface EpochRead {
	epoch: number;
	key_commitment: string;
	rotator_agent_id: string;
	rotator_kid: string;
	signature: string;
	created_at: string;
}

/** An envelope sealed to the caller; a seat can hold up to five candidates for the newest epoch. */
export interface EnvelopeCandidate {
	sender_agent_id: string;
	sender_kid: string;
	recipient_enc_kid: string;
	max_epoch: number;
	sealed: string;
	signature: string;
	/** When the server stored it: the instant its sender's key must have been valid. */
	created_at: string;
}

/** A seat the server lists as lacking the newest epoch's envelope (or holding one sealed to a retired key). */
export interface PendingSeat {
	agent_id: string;
	have_epoch: number | null;
	floor: number;
	stale_enc_kid: boolean;
}

export interface SpaceKeysRead {
	epochs: EpochRead[];
	/** Null on a space created without one; a reader then refuses every envelope. */
	path_key_commitment: string | null;
	my_envelopes: EnvelopeCandidate[];
	my_floor: number;
	pending: PendingSeat[];
	rotation_due: boolean;
}

export interface RejectEnvelopesBody {
	max_epoch: number;
	sender_agent_id: string;
}
