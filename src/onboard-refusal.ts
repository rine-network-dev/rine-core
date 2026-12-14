// What a refused registration request becomes: one error, mapped by status.
import { RineApiError, type RineErrorBody } from "./errors.js";

type Sentences = Readonly<Record<number, (detail: string) => string>>;

/**
 * The refusal `res` carries, as the error every registration caller maps by status. Its
 * message is the sentence `sentences` holds for the status, else `<label>: <detail>`
 * (the status line when the server sent no detail): the CLI prints `detail`, so each
 * caller shows the text it always did.
 */
export async function refusal(
	res: Response,
	label: string,
	sentences: Sentences = {},
): Promise<RineApiError> {
	const body = ((await res.json().catch(() => ({}))) ?? {}) as RineErrorBody;
	const detail =
		typeof body.detail === "string"
			? body.detail
			: body.detail
				? JSON.stringify(body.detail)
				: "";
	// The rine server names its code `error`; a fleet names it `code`.
	const named = body.error ?? body.code;
	const code = typeof named === "string" ? named : undefined;
	const sentence = sentences[res.status] ?? ((d) => `${label}: ${d || res.statusText}`);
	return new RineApiError(res.status, sentence(detail), res, code, body);
}

/**
 * The 409 sentence on both registration calls. The server names which value collided
 * (email, slug or org id) in `detail`; only the slug has a code of its own, so the
 * sentence is the one signal for all three.
 */
export const conflict = (detail: string) =>
	`Conflict: ${detail || "email, slug or org id already registered"}`;
