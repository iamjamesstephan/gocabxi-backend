import { PRICING_TIME_ZONE } from '../pricing/fare-calculator.js';

/** `YYYY-MM-DD` of an instant in IST. */
export function istDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PRICING_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/**
 * Calendar days a trip spans in IST, counting both ends: 24 Dec 07:00 to
 * 26 Dec 20:00 is 3 days (allowance and minimum km are per day).
 */
export function tripDays(start: Date, end: Date): number {
  const a = Date.parse(`${istDate(start)}T00:00:00Z`);
  const b = Date.parse(`${istDate(end)}T00:00:00Z`);
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}
