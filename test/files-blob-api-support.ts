// A fake rine API and a fake object store for the blob client tests: every request is recorded.
import { HttpClient } from "../src/http.js";

export interface Recorded {
	url: string;
	method: string;
	headers: Record<string, string>;
	redirect: RequestRedirect | undefined;
	body: unknown;
}

type Answer = Response | ((request: Recorded) => Response);

export interface Fake {
	fetch: typeof fetch;
	requests: Recorded[];
}

/** A `fetch` that answers by `"METHOD url"` and records what it was asked. */
export function fakeFetch(answers: Record<string, Answer>): Fake {
	const requests: Recorded[] = [];
	const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const recorded: Recorded = {
			url: String(input),
			method: init?.method ?? "GET",
			headers: { ...(init?.headers as Record<string, string> | undefined) },
			redirect: init?.redirect,
			body: init?.body,
		};
		requests.push(recorded);
		const answer = answers[`${recorded.method} ${recorded.url}`];
		if (answer === undefined) throw new Error(`unexpected request ${recorded.method} ${recorded.url}`);
		return typeof answer === "function" ? answer(recorded) : answer.clone();
	};
	return { fetch: impl as typeof fetch, requests };
}

export const API = "https://api.test";

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** An `HttpClient` that talks to `fake` as the rine API. */
export function clientFor(fake: Fake): HttpClient {
	return new HttpClient({ apiUrl: API, tokenFn: async () => "agent-token", fetch: fake.fetch });
}
