/** `base + path`, with `params` as the query string; a null or undefined value is left out. */
export function urlWithQuery(
	base: string,
	path: string,
	params?: Record<string, string | number | boolean>,
): string {
	const url = base + path;
	if (!params) return url;
	const qs = new URLSearchParams(
		Object.entries(params)
			.filter(([, v]) => v !== undefined && v !== null)
			.map(([k, v]) => [k, String(v)]),
	).toString();
	return qs ? `${url}?${qs}` : url;
}
