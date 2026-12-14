// Reading the JSON a signed or sealed structure carries (a manifest, a space meta, a key envelope).
// Every count in them is written as plain digits, so `4.0`, `4e0` and `1e400` must not read as the
// integers a lenient runtime makes of them: a stock `JSON.parse` loses the notation, and Node 20
// has no hook that keeps it.

const PLAIN_INTEGER = /^(?:0|[1-9]\d*)$/;
/** A JSON string (skipped whole, so digits inside it stay) or a JSON number. */
const TOKEN = /"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/**
 * Parses JSON text. A number that is not written as plain digits (a sign, a fraction part or an
 * exponent) reads as `null`, which no count, epoch or size rule accepts. Use it to read a
 * structure that is validated, never for a payload whose other numbers must survive.
 */
export function parseIntegerJson(text: string): unknown {
	return JSON.parse(
		text.replace(TOKEN, (token) => (token.startsWith('"') || PLAIN_INTEGER.test(token) ? token : "null")),
	);
}

/** Strict UTF-8 without a byte order mark (UTF-16 text is not UTF-8), then {@link parseIntegerJson}. */
export function parseIntegerJsonBytes(bytes: Uint8Array): unknown {
	return parseIntegerJson(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
}
