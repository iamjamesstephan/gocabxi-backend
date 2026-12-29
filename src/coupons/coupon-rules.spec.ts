import { calculateFare, withDiscount } from '../pricing/fare-calculator.js';
import {
  applyCoupons,
  couponDiscount,
  normalizeCode,
  type CouponTerms,
} from './coupon-rules.js';

const terms = (t: Partial<CouponTerms>): CouponTerms => ({
  id: 'c',
  code: 'C',
  name: 'C',
  discountType: 'percent',
  percentBp: null,
  amountPaise: null,
  maxDiscountPaise: null,
  ...t,
});

describe('couponDiscount', () => {
  it('takes a percentage, capped at the maximum', () => {
    expect(couponDiscount(terms({ percentBp: 1000 }), 168_000)).toBe(16_800);
    expect(
      couponDiscount(
        terms({ percentBp: 1000, maxDiscountPaise: 10_000 }),
        168_000,
      ),
    ).toBe(10_000);
  });

  it('takes a fixed amount, never more than the fare', () => {
    const fixed = terms({ discountType: 'fixed', amountPaise: 10_000 });
    expect(couponDiscount(fixed, 168_000)).toBe(10_000);
    expect(couponDiscount(fixed, 5_000)).toBe(5_000);
  });
});

describe('applyCoupons', () => {
  it('applies stacked coupons one after another', () => {
    const result = applyCoupons(
      [
        terms({ code: 'TEN', percentBp: 1000 }),
        terms({ code: 'FLAT', discountType: 'fixed', amountPaise: 10_000 }),
      ],
      100_000,
    );
    expect(result.discountPaise).toBe(20_000);
    expect(result.coupons.map((c) => c.discountPaise)).toEqual([
      10_000, 10_000,
    ]);
  });
});

describe('withDiscount', () => {
  const rule = {
    method: 'per_km',
    baseFarePaise: 0,
    perKmPaise: 1_200,
    includedKm: 0,
    extraKmPaise: 0,
    minKmPerDay: 0,
    packageHours: null,
    extraHourPaise: 0,
    driverAllowanceMode: 'included',
    driverAllowancePaise: 0,
    nightChargePaise: 0,
    nightStart: '22:00',
    nightEnd: '06:00',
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
  } as unknown as Parameters<typeof calculateFare>[0];
  const input = { distanceKm: 140, pickupAt: new Date('2026-12-31T05:00:00Z') };

  it('matches calculateFare with the same discount', () => {
    const plain = calculateFare(rule, input);
    expect(withDiscount(plain, 10_000)).toEqual(
      calculateFare(rule, { ...input, discountPaise: 10_000 }),
    );
    expect(withDiscount(withDiscount(plain, 10_000), 0)).toEqual(plain);
  });
});

describe('normalizeCode', () => {
  it('ignores case and spaces', () => {
    expect(normalizeCode(' go 100 ')).toBe('GO100');
  });
});
