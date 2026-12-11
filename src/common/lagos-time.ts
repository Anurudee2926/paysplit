/**
 * Nigeria (Africa/Lagos) is always UTC+1 — it has no daylight saving — so we
 * can convert with a fixed one-hour offset instead of a timezone library.
 */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;

/** "2026-12-25" — the calendar date in Lagos for an instant. */
export function lagosDateKey(instant: Date): string {
  return new Date(instant.getTime() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

/** The UTC instant of Lagos midnight at the start of `instant`'s Lagos day. */
export function startOfLagosDay(instant: Date): Date {
  const key = lagosDateKey(instant);
  return new Date(Date.parse(`${key}T00:00:00.000Z`) - LAGOS_OFFSET_MS);
}

/** UTC instant for a Lagos wall-clock time. `month` is 0-based like JS Date. */
export function lagosToUtc(year: number, month: number, day: number, hour: number): Date {
  return new Date(Date.UTC(year, month, day, hour) - LAGOS_OFFSET_MS);
}

/** Lagos wall-clock parts for an instant. */
export function lagosParts(instant: Date) {
  const d = new Date(instant.getTime() + LAGOS_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
  };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}
