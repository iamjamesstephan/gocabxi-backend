import {
  calculateFare,
  inNightWindow,
  type FareRule,
} from './fare-calculator.js';

/** A rule with everything off; tests switch on what they exercise. */
const rule = (overrides: Partial<FareRule>): FareRule => ({
  method: 'per_km',
  baseFarePaise: 0,
  perKmPaise: 0,
  includedKm: 0,
  extraKmPaise: 0,
  minKmPerDay: 0,
  packageHours: null,
  extraHourPaise: 0,
  driverAllowanceMode: 'included',
  driverAllowancePaise: 0,
  nightChargePaise: 0,
  nightStart: '22:00:00',
  nightEnd: '06:00:00',
  waitingFreeMinutes: 0,
  waitingPerMinutePaise: 0,
  tollPolicy: 'excluded',
  tollPaise: 0,
  parkingPolicy: 'excluded',
  parkingPaise: 0,
  permitPolicy: 'excluded',
  permitPaise: 0,
  minimumFarePaise: 0,
  taxRateBp: 500,
  ...overrides,
});

/** 10:00 IST = 04:30 UTC. */
const DAY = new Date('2026-12-10T04:30:00Z');
/** 23:30 IST = 18:00 UTC. */
const NIGHT = new Date('2026-12-10T18:00:00Z');

describe('calculateFare', () => {
  it('per km: base + distance + allowance + included toll, GST on the total', () => {
    const fare = calculateFare(
      rule({
        baseFarePaise: 30_000, // ₹300
        perKmPaise: 1_200, // ₹12/km
        driverAllowanceMode: 'charged',
        driverAllowancePaise: 15_000, // ₹150/day
        tollPolicy: 'included',
        tollPaise: 25_000, // ₹250
      }),
      { distanceKm: 100, pickupAt: DAY },
    );
    // 300 + 1200 + 150 + 250 = ₹1900; GST 5% = ₹95
    expect(fare.lines).toEqual([
      { code: 'base_fare', label: 'Base Fare', amountPaise: 30_000 },
      {
        code: 'distance_charge',
        label: 'Distance Charge',
        amountPaise: 120_000,
      },
      {
        code: 'driver_allowance',
        label: 'Driver Allowance',
        amountPaise: 15_000,
      },
      { code: 'toll', label: 'Toll', amountPaise: 25_000 },
      { code: 'tax', label: 'Taxes', amountPaise: 9_500 },
    ]);
    expect(fare.subtotalPaise).toBe(190_000);
    expect(fare.totalPaise).toBe(199_500);
  });

  it('per km: km inside the base fare are not charged twice', () => {
    const fare = calculateFare(
      rule({
        baseFarePaise: 20_000,
        includedKm: 10,
        perKmPaise: 1_500,
        taxRateBp: 0,
      }),
      { distanceKm: 25, pickupAt: DAY },
    );
    expect(fare.totalPaise).toBe(20_000 + 15 * 1_500);
  });

  it('round trip: bills at least the minimum km per day, allowance per day', () => {
    const fare = calculateFare(
      rule({
        perKmPaise: 1_100,
        minKmPerDay: 250,
        driverAllowanceMode: 'charged',
        driverAllowancePaise: 30_000,
        taxRateBp: 0,
      }),
      { distanceKm: 380, pickupAt: DAY, days: 2 },
    );
    expect(fare.details.billableKm).toBe(500);
    expect(fare.totalPaise).toBe(500 * 1_100 + 2 * 30_000);
  });

  it('fixed: flat fare, extra km past the included distance', () => {
    const fixed = rule({
      method: 'fixed',
      baseFarePaise: 80_000,
      includedKm: 40,
      extraKmPaise: 1_800,
      taxRateBp: 0,
    });
    expect(
      calculateFare(fixed, { distanceKm: 35, pickupAt: DAY }).totalPaise,
    ).toBe(80_000);
    expect(
      calculateFare(fixed, { distanceKm: 45.5, pickupAt: DAY }).totalPaise,
    ).toBe(80_000 + 9_900);
  });

  it('package: extra hours and km beyond the package', () => {
    const fare = calculateFare(
      rule({
        method: 'package',
        baseFarePaise: 220_000, // 8 h / 80 km
        packageHours: 8,
        includedKm: 80,
        extraKmPaise: 1_400,
        extraHourPaise: 20_000,
        taxRateBp: 0,
      }),
      { distanceKm: 95, pickupAt: DAY, hours: 9.25 },
    );
    expect(fare.lines.map((l) => [l.code, l.amountPaise])).toEqual([
      ['base_fare', 220_000],
      ['extra_km', 15 * 1_400],
      ['extra_hours', 2 * 20_000],
    ]);
  });

  it('adds the night charge only for a pickup in the night window', () => {
    const night = rule({
      baseFarePaise: 50_000,
      nightChargePaise: 25_000,
      taxRateBp: 0,
    });
    expect(
      calculateFare(night, { distanceKm: 1, pickupAt: DAY }).totalPaise,
    ).toBe(50_000);
    const fare = calculateFare(night, { distanceKm: 1, pickupAt: NIGHT });
    expect(fare.totalPaise).toBe(75_000);
    expect(fare.details.nightChargeApplied).toBe(true);
  });

  it('raises a short trip to the minimum fare', () => {
    const fare = calculateFare(
      rule({ perKmPaise: 1_200, minimumFarePaise: 30_000 }),
      { distanceKm: 5, pickupAt: DAY },
    );
    expect(
      fare.lines.find((l) => l.code === 'minimum_fare_adjustment')?.amountPaise,
    ).toBe(24_000);
    expect(fare.subtotalPaise).toBe(30_000);
    expect(fare.totalPaise).toBe(31_500);
  });

  it('applies the discount before tax and never below zero', () => {
    const base = rule({ baseFarePaise: 100_000 });
    const fare = calculateFare(base, {
      distanceKm: 0,
      pickupAt: DAY,
      discountPaise: 20_000,
    });
    expect(fare.discountPaise).toBe(20_000);
    expect(fare.taxPaise).toBe(4_000);
    expect(fare.totalPaise).toBe(84_000);
    const all = calculateFare(base, {
      distanceKm: 0,
      pickupAt: DAY,
      discountPaise: 500_000,
    });
    expect(all.totalPaise).toBe(0);
  });

  it('leaves excluded and at-actual charges out of the fare, but reports them', () => {
    const fare = calculateFare(
      rule({
        baseFarePaise: 10_000,
        tollPolicy: 'actual',
        tollPaise: 50_000,
        parkingPolicy: 'excluded',
        parkingPaise: 5_000,
        driverAllowanceMode: 'excluded',
        driverAllowancePaise: 15_000,
        waitingFreeMinutes: 30,
        waitingPerMinutePaise: 200,
        taxRateBp: 0,
      }),
      { distanceKm: 0, pickupAt: DAY },
    );
    expect(fare.totalPaise).toBe(10_000);
    expect(fare.details).toMatchObject({
      toll: 'actual',
      parking: 'excluded',
      driverAllowance: { mode: 'excluded', perDayPaise: 0 },
      waiting: { freeMinutes: 30, perMinutePaise: 200 },
    });
  });

  it('rounds fractional amounts to the paisa', () => {
    const fare = calculateFare(rule({ perKmPaise: 1_250, taxRateBp: 500 }), {
      distanceKm: 12.37,
      pickupAt: DAY,
    });
    expect(fare.subtotalPaise).toBe(15_463); // 12.37 × 1250 = 15462.5
    expect(fare.taxPaise).toBe(773); // 773.15
    expect(Number.isInteger(fare.totalPaise)).toBe(true);
  });

  it('rejects a negative or invalid distance', () => {
    expect(() =>
      calculateFare(rule({}), { distanceKm: -1, pickupAt: DAY }),
    ).toThrow(RangeError);
    expect(() =>
      calculateFare(rule({}), { distanceKm: NaN, pickupAt: DAY }),
    ).toThrow(RangeError);
  });
});

describe('inNightWindow', () => {
  it('handles a window across midnight, in IST', () => {
    const ist = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00+05:30`);
    expect(inNightWindow(ist('22:00'), '22:00', '06:00')).toBe(true);
    expect(inNightWindow(ist('03:15'), '22:00', '06:00')).toBe(true);
    expect(inNightWindow(ist('06:00'), '22:00', '06:00')).toBe(false);
    expect(inNightWindow(ist('21:59'), '22:00', '06:00')).toBe(false);
  });

  it('handles a window within one day', () => {
    const ist = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00+05:30`);
    expect(inNightWindow(ist('01:00'), '00:00', '05:00')).toBe(true);
    expect(inNightWindow(ist('05:00'), '00:00', '05:00')).toBe(false);
  });
});
