import { istDate, tripDays } from './trip-days.js';

describe('trip days', () => {
  it('uses the IST calendar date', () => {
    // 20:00 UTC is 01:30 the next day in IST.
    expect(istDate(new Date('2026-12-24T20:00:00Z'))).toBe('2026-12-25');
  });

  it('counts both ends', () => {
    expect(
      tripDays(
        new Date('2026-12-24T07:00:00+05:30'),
        new Date('2026-12-26T20:00:00+05:30'),
      ),
    ).toBe(3);
    expect(
      tripDays(
        new Date('2026-12-24T07:00:00+05:30'),
        new Date('2026-12-24T22:00:00+05:30'),
      ),
    ).toBe(1);
  });

  it('crosses month ends', () => {
    expect(
      tripDays(
        new Date('2026-12-31T23:00:00+05:30'),
        new Date('2027-01-01T01:00:00+05:30'),
      ),
    ).toBe(2);
  });
});
