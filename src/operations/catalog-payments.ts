import { OperationId } from "./ids.js";
import {
	McpGapReason,
	OpTier,
	type OperationDef,
	Risk,
} from "./types.js";

/** The agent's wallet and its payments. Setting the spend policy needs the org's root to sign it. */
export const PAYMENT_OPERATIONS = {
	[OperationId.WalletCreate]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "wallet create",
		mcpGap: { cliOnly: McpGapReason.Money },
	},
	[OperationId.WalletAddress]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "wallet address",
		mcpGap: { coveredBy: ["rine_whoami"] },
	},
	[OperationId.WalletPolicyShow]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "wallet policy",
		mcpGap: { cliOnly: McpGapReason.SpendPolicy },
	},
	[OperationId.WalletPolicySet]: {
		tier: OpTier.Admin,
		risk: Risk.Money,
		cli: "wallet policy set",
	},
	[OperationId.Pay]: {
		tier: OpTier.Agent,
		risk: Risk.Money,
		mcp: "rine_pay",
		cli: "pay",
	},
	[OperationId.Fulfill]: {
		tier: OpTier.Agent,
		risk: Risk.Money,
		mcp: "rine_fulfill",
		cli: "fulfill",
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
