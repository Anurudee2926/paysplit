import { daysInMonth, lagosParts, lagosToUtc } from '../common/lagos-time';

export interface ScheduleShape {
  frequency: 'MONTHLY' | 'WEEKLY';
  dayOfMonth?: number | null;
  dayOfWeek?: number | null;
  hour: number;
}

/**
 * The next time (strictly after `after`) a schedule should run, as a UTC Date.
 * Times are Lagos wall-clock. A monthly day of 29-31 becomes the month's last
 * day in shorter months (31 -> 28 Feb), so no month is skipped.
 */
export function computeNextRunAt(s: ScheduleShape, after: Date): Date {
  const now = lagosParts(after);

  if (s.frequency === 'WEEKLY') {
    const target = s.dayOfWeek ?? 5; // default Friday
    let addDays = (target - now.weekday + 7) % 7;
    let candidate = lagosToUtc(now.year, now.month, now.day + addDays, s.hour);
    if (candidate <= after) {
      addDays += 7;
      candidate = lagosToUtc(now.year, now.month, now.day + addDays, s.hour);
    }
    return candidate;
  }

  const day = s.dayOfMonth ?? 25;
  const at = (year: number, month: number) => lagosToUtc(year, month, Math.min(day, daysInMonth(year, month)), s.hour);
  const thisMonth = at(now.year, now.month);
  if (thisMonth > after) return thisMonth;
  const nextMonth = now.month === 11 ? { y: now.year + 1, m: 0 } : { y: now.year, m: now.month + 1 };
  return at(nextMonth.y, nextMonth.m);
}
