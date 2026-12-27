import type { FareBreakdown } from '../pricing/fare-calculator.js';
import { istDate } from '../quotes/trip-days.js';

export type ExtraCode = 'extra_km' | 'waiting' | 'toll' | 'parking';
export const EXTRA_CODES: ExtraCode[] = [
  'extra_km',
  'waiting',
  'toll',
  'parking',
];

export interface ExtraLine {
  code: ExtraCode | 'adjustment';
  label: string;
  amountPaise: number;
  /** GST applies (extra km, waiting, adjustment); tolls and parking pass through at cost. */
  taxable: boolean;
}

export interface TripActuals {
  actualKm: number | null;
  waitingMinutes: number | null;
  tollPaise: number | null;
  parkingPaise: number | null;
}

export interface FinalFareResult {
  extras: ExtraLine[];
  extrasTaxPaise: number;
  totalPaise: number;
  basis: {
    actualKm: number | null;
    billableKm: number;
    toleranceKm: number;
    extraKm: number;
    extraKmRatePaise: number;
    waitingMinutes: number | null;
    freeWaitingMinutes: number;
    chargedWaitingMinutes: number;
  };
}

const kmCharge = (km: number, ratePaise: number) =>
  Math.round((Math.round(km * 100) * ratePaise) / 100);

/**
 * The fare after the trip (PRICE-007..009): the booked fare (never recalculated,
 * BR-008) plus extra km beyond the billable km and a tolerance, waiting beyond
 * the free minutes, and toll/parking when the rule bills them at actual. GST at
 * the booking's rate applies to extra km, waiting and the adjustment; tolls and
 * parking are reimbursed at cost.
 */
export function finalFare(
  fare: FareBreakdown,
  actuals: TripActuals,
  opts: {
    toleranceKm: number;
    waived?: readonly string[];
    adjustmentPaise?: number;
  },
): FinalFareResult {
  const waived = new Set(opts.waived ?? []);
  const d = fare.details;
  const extras: ExtraLine[] = [];
  const add = (line: ExtraLine) => {
    if (line.amountPaise !== 0 && !waived.has(line.code)) extras.push(line);
  };

  const extraKm =
    actuals.actualKm === null
      ? 0
      : Math.max(
          0,
          Math.round(
            (actuals.actualKm - d.billableKm - opts.toleranceKm) * 10,
          ) / 10,
        );
  add({
    code: 'extra_km',
    label: `Extra KM (${extraKm} km)`,
    amountPaise: kmCharge(extraKm, d.extraKmRatePaise),
    taxable: true,
  });

  const free = d.waiting?.freeMinutes ?? 0;
  const chargedWaiting =
    d.waiting && actuals.waitingMinutes !== null
      ? Math.max(0, actuals.waitingMinutes - free)
      : 0;
  add({
    code: 'waiting',
    label: `Waiting (${chargedWaiting} min)`,
    amountPaise: chargedWaiting * (d.waiting?.perMinutePaise ?? 0),
    taxable: true,
  });

  if (d.toll === 'actual') {
    add({
      code: 'toll',
      label: 'Toll (at actual)',
      amountPaise: actuals.tollPaise ?? 0,
      taxable: false,
    });
  }
  if (d.parking === 'actual') {
    add({
      code: 'parking',
      label: 'Parking (at actual)',
      amountPaise: actuals.parkingPaise ?? 0,
      taxable: false,
    });
  }
  if (opts.adjustmentPaise) {
    extras.push({
      code: 'adjustment',
      label: 'Adjustment',
      amountPaise: opts.adjustmentPaise,
      taxable: true,
    });
  }

  const taxable = extras
    .filter((e) => e.taxable)
    .reduce((s, e) => s + e.amountPaise, 0);
  const passThrough = extras
    .filter((e) => !e.taxable)
    .reduce((s, e) => s + e.amountPaise, 0);
  const extrasTaxPaise = Math.round((taxable * fare.taxRateBp) / 10_000);
  return {
    extras,
    extrasTaxPaise,
    totalPaise: fare.totalPaise + taxable + extrasTaxPaise + passThrough,
    basis: {
      actualKm: actuals.actualKm,
      billableKm: d.billableKm,
      toleranceKm: opts.toleranceKm,
      extraKm,
      extraKmRatePaise: d.extraKmRatePaise,
      waitingMinutes: actuals.waitingMinutes,
      freeWaitingMinutes: free,
      chargedWaitingMinutes: chargedWaiting,
    },
  };
}

/** Indian financial year (April-March) of a date, in IST: `2026-27`. */
export function financialYear(at: Date): string {
  const [y, m] = istDate(at).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** `GCX/2627/000001`: within GST's 16-character limit, sequential per year. */
export function invoiceNumber(fy: string, n: number): string {
  const [start, end] = fy.split('-');
  return `GCX/${start.slice(2)}${end}/${String(n).padStart(6, '0')}`;
}

/** CGST + SGST halves within a state, IGST across states. */
export function gstSplit(taxPaise: number, interState: boolean) {
  if (interState) return { cgstPaise: 0, sgstPaise: 0, igstPaise: taxPaise };
  const cgstPaise = Math.floor(taxPaise / 2);
  return { cgstPaise, sgstPaise: taxPaise - cgstPaise, igstPaise: 0 };
}
