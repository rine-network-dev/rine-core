import { HttpMethod } from "../admin-routes.js";
import { OperationId } from "./ids.js";
import {
	McpGapReason,
	OpTier,
	type OperationDef,
	Risk,
} from "./types.js";

/** Received attachments, and what the org's file storage holds. */
export const FILES_OPERATIONS = {
	[OperationId.AttachmentSave]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		mcp: "rine_attachment_save",
		cli: "attachments save",
	},
	[OperationId.AttachmentList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "attachments ls",
		mcpGap: { coveredBy: ["rine_read", "rine_inbox"] },
	},
	[OperationId.AttachmentReport]: {
		tier: OpTier.Agent,
		risk: Risk.SelfWrite,
		cli: "report",
		mcpGap: { cliOnly: McpGapReason.E2eeDisclosure },
	},
	[OperationId.FilesUsage]: {
		risk: Risk.Read,
		mcp: "rine_files_usage",
		cli: "files usage",
		routes: [{ method: HttpMethod.Get, template: "/org/files/usage" }],
	},
	[OperationId.FilesList]: {
		tier: OpTier.Agent,
		risk: Risk.Read,
		cli: "files ls",
		mcpGap: { coveredBy: ["rine_files_usage"] },
	},
} satisfies Partial<Record<OperationId, OperationDef>>;
