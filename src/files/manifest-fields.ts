// Field checks a reader applies to what a member sealed: shared by manifest entries and space metas.
export type Fields = Record<string, unknown>;

export const isObject = (value: unknown): value is Fields =>
	value !== null && typeof value === "object" && !Array.isArray(value);

/** An integer in 0..2^53-1. */
export const isCount = (value: unknown): value is number =>
	Number.isSafeInteger(value) && (value as number) >= 0;

/** Whether `object` has exactly the own keys `names`: none missing and none extra. */
export const hasExactKeys = (object: Fields, names: readonly string[]): boolean => {
	const keys = Object.keys(object);
	return keys.length === names.length && names.every((name) => Object.hasOwn(object, name));
};

/** Canonical unpadded base64url text of exactly 32 bytes. */
export const isB64u32 = (value: unknown): value is string =>
	typeof value === "string" && value.length === 43 && Buffer.from(value, "base64url").toString("base64url") === value;
