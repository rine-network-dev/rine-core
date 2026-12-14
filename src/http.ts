import type { HttpMethod } from "./admin-routes.js";
import type { AgentKeysResponse } from "./api-types.js";
import { TtlCache } from "./cache.js";
import { pinsFor, seedOwnPins, sharePins } from "./crypto/key-pins.js";
import { rineErrorFromResponse } from "./errors.js";
import type { HttpClientOptions, LocalAgent, TokenFn } from "./http-options.js";
import { isSpentBudget } from "./files/blob-errors.js";
import { urlWithQuery } from "./http-url.js";
import { MAX_RETRY_WAIT_MS, retryAfterMsFromResponse } from "./retry.js";
import { Tier, requestScope } from "./route-tier.js";
import { sleep } from "./timing.js";

export class HttpClient {
	private readonly opts: HttpClientOptions;
	/** Set on an {@link asAdmin} view: every request signs at this tier. */
	private forcedTier: Tier | undefined;
	private readonly baseUrl: string;
	private readonly tokenFn: TokenFn;
	private readonly canRefresh: boolean;
	private readonly defaultHeaders: Record<string, string>;
	private readonly defaultSignal: AbortSignal | undefined;
	private readonly fetchFn: typeof fetch | undefined;
	/** Per-agent key cache; see {@link HttpClientOptions.keyCache}. */
	readonly keyCache: TtlCache<AgentKeysResponse>;

	constructor(opts: HttpClientOptions) {
		this.opts = opts;
		this.baseUrl = opts.apiUrl;
		this.tokenFn = opts.tokenFn;
		this.canRefresh = opts.canRefresh ?? true;
		this.defaultHeaders = opts.defaultHeaders ?? {};
		this.defaultSignal = opts.signal;
		this.fetchFn = opts.fetch;
		this.keyCache = opts.keyCache ?? new TtlCache();
		if (opts.keyPins) sharePins(this, opts.keyPins);
		if (opts.ownIdentity) seedOwnPins(this, opts.ownIdentity);
	}

	private async request(
		method: HttpMethod,
		path: string,
		body?: unknown,
		params?: Record<string, string | number | boolean>,
		extraHeaders?: Record<string, string>,
	): Promise<unknown> {
		const url = urlWithQuery(this.baseUrl, path, params);

		const doFetch = async (force = false): Promise<Response> => {
			const merged = { ...this.defaultHeaders, ...extraHeaders };
			const scope = requestScope(method, path, merged, this.forcedTier);
			const token = await this.tokenFn(force, scope);
			const headers: Record<string, string> = {
				Authorization: `Bearer ${token}`,
				...merged,
			};
			if (body !== undefined) {
				headers["Content-Type"] = "application/json";
			}
			const init: RequestInit = { method, headers, signal: this.defaultSignal };
			if (body !== undefined) {
				init.body = JSON.stringify(body);
			}
			return (this.fetchFn ?? fetch)(url, init);
		};

		let res = await doFetch();
		if (res.status === 401 && this.canRefresh) {
			res = await doFetch(true);
		}
		// Single 429 retry honoring Retry-After (capped), mirroring the Python SDK's
		// normal-call behavior. The retried response is the one whose body becomes the error.
		//
		// A wait this client is not going to honour is not a wait worth taking:
		// the hour-window limiters (the public directory, group admission)
		// answer `Retry-After` in the thousands of seconds, so sleeping the
		// 30 s cap and retrying is a guaranteed second 429 — the operator just
		// waits half a minute for it. Report the first one instead. A spent file
		// budget (`isSpentBudget`) is no different: a retry cannot lift it.
		if (res.status === 429 && !(await isSpentBudget(res))) {
			const waitMs = retryAfterMsFromResponse(res);
			if (waitMs <= MAX_RETRY_WAIT_MS) {
				await sleep(waitMs);
				res = await doFetch();
			}
		}
		if (!res.ok) throw await rineErrorFromResponse(res);
		if (res.status === 204) return undefined;
		return res.json();
	}

	/**
	 * A view of this client whose every request signs at the admin tier, sharing
	 * its headers, key cache and pins. For the flows that must act as the org or
	 * branch whatever the route: an admin command, or listing sibling agents.
	 */
	asAdmin(): HttpClient {
		return this.view(this.defaultSignal, Tier.Admin);
	}

	/**
	 * A view of this client whose requests abort on `signal` instead of this
	 * client's own (none, when omitted), for the one call that has to outlive a
	 * stop, such as cleaning up a record a cancelled run left behind.
	 */
	withSignal(signal?: AbortSignal): HttpClient {
		return this.view(signal, this.forcedTier);
	}

	private view(signal: AbortSignal | undefined, tier: Tier | undefined): HttpClient {
		const view = new HttpClient({
			...this.opts,
			signal,
			defaultHeaders: this.defaultHeaders,
			keyCache: this.keyCache,
			keyPins: pinsFor(this),
			ownIdentity: undefined,
		});
		view.forcedTier = tier;
		return view;
	}

	/** The agent this client's dir signs agent-tier requests as, when it signs per tier. */
	localAgent(): LocalAgent | undefined {
		return this.opts.localAgent?.();
	}

	get(
		path: string,
		params?: Record<string, string | number | boolean>,
		extraHeaders?: Record<string, string>,
	): Promise<unknown> {
		return this.request("GET", path, undefined, params, extraHeaders);
	}

	post(
		path: string,
		body?: unknown,
		extraHeaders?: Record<string, string>,
	): Promise<unknown> {
		return this.request("POST", path, body, undefined, extraHeaders);
	}

	put(
		path: string,
		body?: unknown,
		extraHeaders?: Record<string, string>,
	): Promise<unknown> {
		return this.request("PUT", path, body, undefined, extraHeaders);
	}

	patch(
		path: string,
		body?: unknown,
		extraHeaders?: Record<string, string>,
	): Promise<unknown> {
		return this.request("PATCH", path, body, undefined, extraHeaders);
	}

	/**
	 * `params` exists so a DELETE that carries a query parameter can still be
	 * written as one path literal. `mls_removal_epoch` is the caller
	 * (`deleteGroupMember`): spliced into the path string it becomes a literal no
	 * route matches, which is invisible to a reader and to the client⇄server
	 * contract test that extracts these paths. `body` is for the one DELETE that
	 * carries a required reason (`DELETE /org/allow/{id}`).
	 */
	delete(
		path: string,
		extraHeaders?: Record<string, string>,
		params?: Record<string, string | number | boolean>,
		body?: unknown,
	): Promise<unknown> {
		return this.request("DELETE", path, body, params, extraHeaders);
	}

	async markDelivered(
		agentId: string,
		messageIds: string[],
		extraHeaders?: Record<string, string>,
	): Promise<{ marked: number }> {
		return this.post(
			`/agents/${agentId}/messages/mark-delivered`,
			{ message_ids: messageIds },
			extraHeaders,
		) as Promise<{ marked: number }>;
	}

	/** Unauthenticated GET for public endpoints (e.g. /directory/*). */
	static async publicGet(
		apiUrl: string,
		path: string,
		params?: URLSearchParams,
	): Promise<unknown> {
		const qs = params?.toString();
		const url = qs ? `${apiUrl}${path}?${qs}` : `${apiUrl}${path}`;
		const res = await fetch(url, { headers: { Accept: "application/json" } });
		if (!res.ok) throw await rineErrorFromResponse(res);
		return res.json();
	}
}
