import { computeNextRunAt } from './schedule.util';

// Lagos = UTC+1, so 09:00 Lagos = 08:00Z.
describe('computeNextRunAt', () => {
  it('runs later this month when the day has not passed', () => {
    const next = computeNextRunAt({ frequency: 'MONTHLY', dayOfMonth: 25, hour: 9 }, new Date('2026-12-11T10:00:00Z'));
    expect(next.toISOString()).toBe('2026-12-25T08:00:00.000Z');
  });

  it('moves to next month (and next year) once the time has passed', () => {
    const next = computeNextRunAt({ frequency: 'MONTHLY', dayOfMonth: 25, hour: 9 }, new Date('2026-12-25T08:00:00Z'));
    expect(next.toISOString()).toBe('2027-01-25T08:00:00.000Z');
  });

  it('clamps day 31 to the last day of short months', () => {
    const next = computeNextRunAt({ frequency: 'MONTHLY', dayOfMonth: 31, hour: 9 }, new Date('2027-02-01T00:00:00Z'));
    expect(next.toISOString()).toBe('2027-02-28T08:00:00.000Z');
  });

  it('finds the next weekday for weekly schedules', () => {
    // 2026-12-11 is a Friday (5). Next Monday (1) 07:00 Lagos = 06:00Z on the 14th.
    const next = computeNextRunAt({ frequency: 'WEEKLY', dayOfWeek: 1, hour: 7 }, new Date('2026-12-11T12:00:00Z'));
    expect(next.toISOString()).toBe('2026-12-14T06:00:00.000Z');
  });

  it('skips to next week when today’s slot has passed', () => {
    const next = computeNextRunAt({ frequency: 'WEEKLY', dayOfWeek: 5, hour: 9 }, new Date('2026-12-11T09:00:00Z'));
    expect(next.toISOString()).toBe('2026-12-18T08:00:00.000Z');
  });

  it('uses the Lagos date near midnight UTC', () => {
    // 23:30Z on the 24th is already 00:30 on the 25th in Lagos; 09:00 that day is still ahead.
    const next = computeNextRunAt({ frequency: 'MONTHLY', dayOfMonth: 25, hour: 9 }, new Date('2026-12-24T23:30:00Z'));
    expect(next.toISOString()).toBe('2026-12-25T08:00:00.000Z');
  });
});
