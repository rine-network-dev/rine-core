/**
 * The ONE place an x402 message turns into the body of a `/messages` send or
 * reply: its payload sealed to the recipient, the cleartext envelope fields
 * beside it, and the status marker when the sender chose to emit one. The CLI,
 * the MCP server, the SDK and the payee receipt all send through it.
 */

import { sealForAgent } from "../crypto/message.js";
import type { HttpClient } from "../http.js";
import type { BuiltX402Message } from "./messages.js";

/** The request body carrying `built`, its payload sealed for `recipientAgentId`. */
export async function sealedX402Body(
	client: Pick<HttpClient, "get">,
	configDir: string,
	parties: {
		readonly senderAgentId: string;
		readonly recipientAgentId: string;
	},
	built: BuiltX402Message,
): Promise<Record<string, unknown>> {
	const encrypted = await sealForAgent(client, configDir, parties, built.payload);
	const body: Record<string, unknown> = {
		type: built.type,
		content_type: built.content_type,
		payload_schema: built.payload_schema,
		...encrypted,
	};
	if (built.metadata) body.metadata = built.metadata;
	return body;
}
