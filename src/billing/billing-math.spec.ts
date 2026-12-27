import type { FareBreakdown } from '../pricing/fare-calculator.js';
import {
  financialYear,
  finalFare,
  gstSplit,
  invoiceNumber,
} from './billing-math.js';

/** ₹3,600 + 5% GST = ₹3,780 for 300 billable km at ₹12/km. */
const fare = (
  overrides: Partial<FareBreakdown['details']> = {},
): FareBreakdown => ({
  lines: [],
  subtotalPaise: 360_000,
  discountPaise: 0,
  taxPaise: 18_000,
  taxRateBp: 500,
  totalPaise: 378_000,
  details: {
    method: 'per_km',
    billableKm: 300,
    includedKm: 0,
    extraKmRatePaise: 1_200,
    driverAllowance: { mode: 'included', perDayPaise: 0 },
    nightChargeApplied: false,
    waiting: { freeMinutes: 30, perMinutePaise: 200 },
    toll: 'actual',
    parking: 'excluded',
    permit: 'excluded',
    ...overrides,
  },
});
const none = {
  actualKm: null,
  waitingMinutes: null,
  tollPaise: null,
  parkingPaise: null,
};

describe('finalFare', () => {
  it('adds nothing when the trip matched the booking', () => {
    const r = finalFare(fare(), { ...none, actualKm: 303 }, { toleranceKm: 5 });
    expect(r).toMatchObject({
      extras: [],
      extrasTaxPaise: 0,
      totalPaise: 378_000,
    });
  });

  it('charges extra km past the tolerance, waiting past the free minutes, and toll at actual', () => {
    const r = finalFare(
      fare(),
      {
        actualKm: 320,
        waitingMinutes: 45,
        tollPaise: 25_000,
        parkingPaise: 5_000,
      },
      { toleranceKm: 5 },
    );
    expect(r.extras).toEqual([
      {
        code: 'extra_km',
        label: 'Extra KM (15 km)',
        amountPaise: 18_000,
        taxable: true,
      },
      {
        code: 'waiting',
        label: 'Waiting (15 min)',
        amountPaise: 3_000,
        taxable: true,
      },
      {
        code: 'toll',
        label: 'Toll (at actual)',
        amountPaise: 25_000,
        taxable: false,
      },
    ]); // parking is 'excluded': the customer paid it directly
    expect(r.extrasTaxPaise).toBe(1_050); // 5% of 21,000
    expect(r.totalPaise).toBe(378_000 + 21_000 + 1_050 + 25_000);
  });

  it('honours waivers and an adjustment', () => {
    const r = finalFare(
      fare(),
      {
        actualKm: 320,
        waitingMinutes: 45,
        tollPaise: 25_000,
        parkingPaise: null,
      },
      { toleranceKm: 5, waived: ['extra_km'], adjustmentPaise: -3_000 },
    );
    expect(r.extras.map((e) => e.code)).toEqual([
      'waiting',
      'toll',
      'adjustment',
    ]);
    expect(r.extrasTaxPaise).toBe(0); // waiting +3000, adjustment -3000
    expect(r.totalPaise).toBe(378_000 + 25_000);
  });
});

describe('invoice numbering and GST', () => {
  it('uses the April-March financial year in IST', () => {
    expect(financialYear(new Date('2027-03-31T18:00:00Z'))).toBe('2026-27'); // 23:30 IST 31 Mar
    expect(financialYear(new Date('2027-03-31T18:31:00Z'))).toBe('2027-28'); // 00:01 IST 1 Apr
  });

  it('keeps invoice numbers within 16 characters', () => {
    const n = invoiceNumber('2026-27', 1);
    expect(n).toBe('GCX/2627/000001');
    expect(n.length).toBeLessThanOrEqual(16);
  });

  it('splits GST within a state and uses IGST across states', () => {
    expect(gstSplit(18_001, false)).toEqual({
      cgstPaise: 9_000,
      sgstPaise: 9_001,
      igstPaise: 0,
    });
    expect(gstSplit(18_001, true)).toEqual({
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 18_001,
    });
  });
});
