// The fleet connect flow's transport: one JSON POST, and a reader for the string fields it returns.
import { refusal } from "./onboard-refusal.js";

const REQUEST_TIMEOUT_MS = 30_000;

/** The connect could not be completed; the message says what to do next. */
export class FleetConnectError extends Error {
	override name = "FleetConnectError";
}

export type Json = Record<string, unknown>;

export async function postJson(send: typeof fetch, url: string, body?: Json): Promise<Json> {
	let res: Response;
	try {
		res = await send(url, {
			method: "POST",
			// A redirect would let another host answer for the one that was dialled.
			redirect: "error",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			headers: body ? { "Content-Type": "application/json" } : {},
			body: body ? JSON.stringify(body) : undefined,
		});
	} catch (err) {
		const cause = err instanceof Error ? err.message : String(err);
		throw new FleetConnectError(`Could not reach the fleet at ${url}: ${cause}`);
	}
	if (!res.ok) throw await refusal(res, "The fleet refused the request");
	const parsed: unknown = await res.json().catch(() => undefined);
	if (typeof parsed !== "object" || parsed === null) {
		throw new FleetConnectError(`The fleet at ${url} answered with something that is not JSON.`);
	}
	return parsed as Json;
}

export function field(from: Json, key: string): string {
	const value = from[key];
	if (typeof value !== "string" || value === "") {
		throw new FleetConnectError(`The fleet's answer has no '${key}'. Is that a rine fleet URL?`);
	}
	return value;
}
