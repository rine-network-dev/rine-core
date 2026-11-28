/** A lazily resolved value, kept only once found, so a later onboarding is picked up. */
export function foundOnce<T>(resolve: () => T | undefined): {
	get: () => T | undefined;
	reset: () => void;
	/** Drop the held value if it is `stale`, so the next `get` resolves again. */
	forget: (stale: T | undefined) => void;
} {
	let value: T | undefined;
	return {
		get: () => {
			value ??= resolve();
			return value;
		},
		reset: () => {
			value = undefined;
		},
		forget: (stale) => {
			if (stale !== undefined && value === stale) value = undefined;
		},
	};
}
