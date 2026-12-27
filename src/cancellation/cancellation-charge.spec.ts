import {
  cancellationCharge,
  windowProblems,
  type CancellationTerms,
} from './cancellation-charge.js';

const terms: CancellationTerms = {
  windows: [
    { minHoursBefore: 2, chargePercent: 25, fixedChargePaise: 0 },
    { minHoursBefore: 24, chargePercent: 0, fixedChargePaise: 0 },
    { minHoursBefore: 0, chargePercent: 50, fixedChargePaise: 5_000 },
  ],
  noShowChargePercent: 100,
};
const PICKUP = new Date('2027-01-10T10:00:00+05:30');
const hoursBefore = (h: number) => new Date(PICKUP.getTime() - h * 3_600_000);
const charge = (
  h: number,
  extra: { noShow?: boolean; totalPaise?: number } = {},
) =>
  cancellationCharge(terms, {
    totalPaise: extra.totalPaise ?? 400_000,
    pickupAt: PICKUP,
    cancelledAt: hoursBefore(h),
    noShow: extra.noShow,
  });

describe('cancellationCharge', () => {
  it('is free a day or more ahead', () => {
    expect(charge(48)).toMatchObject({ chargePaise: 0, chargePercent: 0 });
    expect(charge(24).chargePaise).toBe(0);
  });

  it('uses the window the cancellation falls in', () => {
    expect(charge(23.9)).toMatchObject({
      chargePaise: 100_000,
      chargePercent: 25,
    });
    expect(charge(2).chargePaise).toBe(100_000);
    // 50% + ₹50 fixed
    expect(charge(1)).toMatchObject({
      chargePaise: 205_000,
      chargePercent: 50,
    });
  });

  it('applies the no-show charge after pickup time or when marked', () => {
    expect(charge(-0.5)).toMatchObject({
      chargePaise: 400_000,
      noShow: true,
      window: null,
    });
    expect(charge(30, { noShow: true }).chargePaise).toBe(400_000);
  });

  it('never charges more than the fare', () => {
    expect(charge(1, { totalPaise: 6_000 }).chargePaise).toBe(6_000);
  });

  it('rounds to the paisa', () => {
    expect(charge(5, { totalPaise: 219_525 }).chargePaise).toBe(54_881); // 54881.25
  });
});

describe('windowProblems', () => {
  it('accepts a valid set and names the problems otherwise', () => {
    expect(windowProblems(terms.windows)).toEqual([]);
    expect(windowProblems([])).toContain('At least one window is required');
    expect(
      windowProblems([
        { minHoursBefore: 4, chargePercent: 10, fixedChargePaise: 0 },
        { minHoursBefore: 4, chargePercent: 20, fixedChargePaise: 0 },
      ]),
    ).toEqual([
      'Each window needs a different minHoursBefore',
      'A window with minHoursBefore 0 is required (up to pickup time)',
    ]);
  });
});
