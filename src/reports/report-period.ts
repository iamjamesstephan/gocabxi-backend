import { BadRequestException } from '@nestjs/common';

const DAY = 86_400_000;
const MAX_DAYS = 366;

/** Today's date in India (YYYY-MM-DD). */
export function istToday(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Midnight IST at the start of `date` (YYYY-MM-DD). */
const istMidnight = (date: string) => new Date(`${date}T00:00:00+05:30`);

export interface Period {
  /** Inclusive, IST dates as given. */
  from: string;
  to: string;
  /** The instants to query: [start, end). */
  start: Date;
  end: Date;
}

/**
 * A report period in Indian dates, both ends included (SRS §27: date filters,
 * timezone-aware). Defaults to the last 30 days including today.
 */
export function parsePeriod(
  from?: string,
  to?: string,
  now = new Date(),
): Period {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  for (const [name, value] of [
    ['from', from],
    ['to', to],
  ] as const) {
    if (
      value &&
      (!iso.test(value) || Number.isNaN(istMidnight(value).getTime()))
    ) {
      throw new BadRequestException(`${name} must be a date like 2026-12-01`);
    }
  }
  const toDate = to ?? istToday(now);
  const fromDate =
    from ??
    new Date(istMidnight(toDate).getTime() - 29 * DAY + 330 * 60_000)
      .toISOString()
      .slice(0, 10);
  const start = istMidnight(fromDate);
  const end = new Date(istMidnight(toDate).getTime() + DAY);
  if (end <= start)
    throw new BadRequestException('from must be on or before to');
  if ((end.getTime() - start.getTime()) / DAY > MAX_DAYS) {
    throw new BadRequestException(`A report covers at most ${MAX_DAYS} days`);
  }
  return { from: fromDate, to: toDate, start, end };
}

/** A percentage with one decimal, or null when there is nothing to divide by. */
export function rate(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

/** Rows as CSV (RFC 4180), headers from the first row's keys. */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s =
      v instanceof Date
        ? v.toISOString()
        : typeof v === 'object'
          ? JSON.stringify(v)
          : String(v as string | number | boolean);
    // Spreadsheet formula injection: text starting with = + - @ is shown as text.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return (
    [
      headers.join(','),
      ...rows.map((r) => headers.map((h) => cell(r[h])).join(',')),
    ].join('\r\n') + '\r\n'
  );
}
