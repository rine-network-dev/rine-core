// Small timing primitives shared by the retry and reconnect loops.

/** Resolve after `ms` milliseconds. */
export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Like {@link sleep}, but resolves early when `signal` fires, so a stop during
 * a backoff does not wait out the interval.
 */
export function sleepWithSignal(
	ms: number,
	signal?: AbortSignal,
): Promise<void> {
	if (!signal) return sleep(ms);
	if (ms <= 0 || signal.aborted) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Settle with `work`, or reject with the signal's reason (an `AbortError` by
 * default) as soon as `signal` aborts. The work is not cancelled; its late
 * result is ignored. With no signal this is `work` itself.
 */
export async function raceAbort<T>(
	work: Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	if (!signal) return work;
	signal.throwIfAborted();
	let onAbort: (() => void) | undefined;
	const aborted = new Promise<never>((_, reject) => {
		onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([work, aborted]);
	} finally {
		if (onAbort) signal.removeEventListener("abort", onAbort);
	}
}

/**
 * Settle with `work`, or resolve as soon as `signal` aborts, whichever comes first. Unlike
 * {@link raceAbort} an abort is not an error: it ends a wait the way
 * {@link sleepWithSignal} does, however `work` treats the signal. `work` failing rejects.
 */
export function settleOrAbort(
	work: Promise<unknown>,
	signal: AbortSignal,
): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		const stop = () => signal.removeEventListener("abort", done);
		const done = () => {
			stop();
			resolve();
		};
		if (signal.aborted) return done();
		signal.addEventListener("abort", done, { once: true });
		work.then(done, (err: unknown) => {
			stop();
			reject(err);
		});
	});
}

/** What {@link raceDeadline} rejects with when the work outlasts its time. */
export class DeadlineError extends Error {
	constructor(ms: number) {
		super(`no answer within ${Math.round(ms / 1000)}s`);
		this.name = "DeadlineError";
	}
}

/**
 * Settle with `work`, or reject with a {@link DeadlineError} once `ms` have
 * passed. The work is not cancelled; its late result is ignored. The timer is
 * cleared when the work settles and never keeps the process alive.
 */
export async function raceDeadline<T>(
	work: Promise<T>,
	ms: number,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new DeadlineError(ms)), ms);
		timer.unref?.();
	});
	try {
		return await Promise.race([work, expired]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Proportional (±50%) jitter over a reconnect backoff window: a delay drawn
 * uniformly from half to one and a half times `backoffSeconds`, in milliseconds.
 */
export function jitteredDelayMs(backoffSeconds: number): number {
	return Math.round(backoffSeconds * (0.5 + Math.random()) * 1000);
}
