import { ascii, concat, u32be, u64be, uuidToBytes } from "./bytes.js";
import { assertBranchName, canonicalUuid } from "./derive.js";

/** The leading byte of every `hpke-hybrid-v2` wire and of every seal-context AAD. */
export const VERSION_HYBRID_V2 = 0x04;

const FP_SIZE = 16;
const SEP = new Uint8Array(1);
const VERSION_BYTE = Uint8Array.of(VERSION_HYBRID_V2);

export type SealContext =
	| { kind: "AgentMessage"; recipientAgentId: string }
	| { kind: "BranchBundle"; orgId: string; branch: string }
	| {
			kind: "MlsEscrow";
			orgId: string;
			branch: string;
			groupId: string;
			epoch: number;
			uploaderAgentId: string;
			fp: Uint8Array;
	  }
	| {
			kind: "SpaceEnvelope";
			spaceId: string;
			recipientAgentId: string;
			maxEpoch: number;
	  };

/** Domain-separated AAD binding a seal to its context. */
export function sealContextAad(ctx: SealContext): Uint8Array {
	if (ctx.kind === "AgentMessage") {
		return concat(
			VERSION_BYTE,
			ascii(canonicalUuid(ctx.recipientAgentId, "recipient agent id")),
		);
	}
	if (ctx.kind === "BranchBundle") {
		return concat(
			VERSION_BYTE,
			ascii("rine.v1.branch-bundle"),
			SEP,
			ascii(canonicalUuid(ctx.orgId, "org id")),
			SEP,
			ascii(assertBranchName(ctx.branch)),
		);
	}
	if (ctx.kind === "MlsEscrow") {
		if (!Number.isSafeInteger(ctx.epoch) || ctx.epoch < 0) {
			throw new Error("seal: epoch must be a non-negative safe integer");
		}
		if (ctx.fp.length !== FP_SIZE) {
			throw new Error(`seal: fingerprint must be ${FP_SIZE} bytes`);
		}
		return concat(
			VERSION_BYTE,
			ascii("rine.v1.mls-escrow"),
			SEP,
			ascii(canonicalUuid(ctx.orgId, "org id")),
			SEP,
			ascii(assertBranchName(ctx.branch)),
			SEP,
			ascii(canonicalUuid(ctx.groupId, "group id")),
			SEP,
			u64be(ctx.epoch),
			SEP,
			ascii(canonicalUuid(ctx.uploaderAgentId, "uploader agent id")),
			SEP,
			ctx.fp,
		);
	}
	if (ctx.kind === "SpaceEnvelope") {
		if (
			!Number.isInteger(ctx.maxEpoch) ||
			ctx.maxEpoch < 0 ||
			ctx.maxEpoch > 0xffffffff
		) {
			throw new Error("seal: max epoch must be an unsigned 32-bit integer");
		}
		return concat(
			VERSION_BYTE,
			ascii("rine.v1.space-envelope"),
			SEP,
			uuidToBytes(canonicalUuid(ctx.spaceId, "space id")),
			uuidToBytes(canonicalUuid(ctx.recipientAgentId, "recipient agent id")),
			u32be(ctx.maxEpoch),
		);
	}
	throw new Error(
		`seal: unknown context kind: ${(ctx as { kind: string }).kind}`,
	);
}
