/** Python's `datetime` rendering of the instants the server sends, so both readers print the same text. */

const MICROS_PER_MINUTE = 60_000_000;
const MICROS_PER_SECOND = 1_000_000;
const OFFSET_RE = /(?:Z|([+-])(\d{2}):(\d{2}))$/;

/** The UTC offset of an RFC 3339 instant, in minutes. */
export function offsetOf(createdAt: string): number {
	const match = OFFSET_RE.exec(createdAt);
	if (match?.[1] === undefined) return 0;
	const minutes = Number(match[2]) * 60 + Number(match[3]);
	return match[1] === "-" ? -minutes : minutes;
}

function pad(value: number, width: number): string {
	return String(value).padStart(width, "0");
}

/**
 * `datetime.isoformat()` as Python renders an aware time: the wall clock at the original offset,
 * `+HH:MM` rather than `Z`, and the microsecond field only when it is not zero.
 */
export function pythonIsoformat(micros: number, offsetMinutes: number): string {
	const local = micros + offsetMinutes * MICROS_PER_MINUTE;
	const seconds = Math.floor(local / MICROS_PER_SECOND);
	const fraction = local - seconds * MICROS_PER_SECOND;
	const wall = new Date(seconds * 1000).toISOString().slice(0, 19);
	const sign = offsetMinutes < 0 ? "-" : "+";
	const abs = Math.abs(offsetMinutes);
	const zone = `${sign}${pad(Math.floor(abs / 60), 2)}:${pad(abs % 60, 2)}`;
	return `${wall}${fraction === 0 ? "" : `.${pad(fraction, 6)}`}${zone}`;
}
