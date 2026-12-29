import { istToday, parsePeriod, rate, toCsv } from './report-period.js';

describe('parsePeriod', () => {
  const now = new Date('2026-12-28T20:00:00Z'); // 29 Dec, 01:30 IST

  it('uses Indian dates: today is already 29 Dec', () => {
    expect(istToday(now)).toBe('2026-12-29');
  });

  it('defaults to the last 30 days including today', () => {
    const p = parsePeriod(undefined, undefined, now);
    expect(p).toMatchObject({ from: '2026-11-30', to: '2026-12-29' });
    expect(p.start.toISOString()).toBe('2026-11-29T18:30:00.000Z');
    expect(p.end.toISOString()).toBe('2026-12-29T18:30:00.000Z');
  });

  it('includes both ends', () => {
    const p = parsePeriod('2026-12-01', '2026-12-01');
    expect(p.end.getTime() - p.start.getTime()).toBe(86_400_000);
  });

  it('rejects bad or reversed dates and over a year', () => {
    expect(() => parsePeriod('01-12-2026')).toThrow(
      'from must be a date like 2026-12-01',
    );
    expect(() => parsePeriod('2026-12-10', '2026-12-01')).toThrow(
      'from must be on or before to',
    );
    expect(() => parsePeriod('2025-01-01', '2026-12-01')).toThrow(
      'A report covers at most 366 days',
    );
  });
});

describe('rate', () => {
  it('is a percentage with one decimal, or null', () => {
    expect(rate(1, 3)).toBe(33.3);
    expect(rate(0, 0)).toBeNull();
  });
});

describe('toCsv', () => {
  it('quotes where needed and neutralises formulas', () => {
    expect(
      toCsv([{ a: 'x,y', b: 'say "hi"', c: '=SUM(A1)', d: -12.5, e: null }]),
    ).toBe('a,b,c,d,e\r\n"x,y","say ""hi""",\'=SUM(A1),-12.5,\r\n');
  });

  it('is empty without rows', () => {
    expect(toCsv([])).toBe('');
  });
});
