import type { PricingRule } from '../database/schema.js';

/** All platform times are shown and priced in India Standard Time. */
export const PRICING_TIME_ZONE = 'Asia/Kolkata';

export interface FareInput {
  /** Trip distance in km: one way, or the whole journey for a round trip. */
  distanceKm: number;
  pickupAt: Date;
  /** Calendar days of the trip (round trips); allowance and minimum km are per day. Default 1. */
  days?: number;
  /** Booked hours (local rental packages). */
  hours?: number;
  /** Validated discount to apply before tax. Default 0. */
  discountPaise?: number;
}

export type FareLineCode =
  | 'base_fare'
  | 'distance_charge'
  | 'extra_km'
  | 'extra_hours'
  | 'driver_allowance'
  | 'night_charge'
  | 'toll'
  | 'parking'
  | 'permit'
  | 'minimum_fare_adjustment'
  | 'discount'
  | 'tax';

export interface FareLine {
  code: FareLineCode;
  label: string;
  /** Negative for the discount. */
  amountPaise: number;
}

export type ChargePolicy = 'included' | 'excluded' | 'actual';

export interface FareBreakdown {
  /** Only lines with an amount, in display order (SRS §21). */
  lines: FareLine[];
  /** Before discount and tax, after the minimum fare. */
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  taxRateBp: number;
  totalPaise: number;
  /** Facts the quote shows next to the price (Customer UI §16-19). */
  details: {
    method: PricingRule['method'];
    billableKm: number;
    includedKm: number;
    extraKmRatePaise: number;
    driverAllowance: {
      mode: PricingRule['driverAllowanceMode'];
      perDayPaise: number;
    };
    nightChargeApplied: boolean;
    waiting: { freeMinutes: number; perMinutePaise: number } | null;
    toll: ChargePolicy;
    parking: ChargePolicy;
    permit: ChargePolicy;
  };
}

/** Pricing fields a rule needs, with GST and the night window resolved (see `withDefaults`). */
export type FareRule = Pick<
  PricingRule,
  | 'method'
  | 'baseFarePaise'
  | 'perKmPaise'
  | 'includedKm'
  | 'extraKmPaise'
  | 'minKmPerDay'
  | 'packageHours'
  | 'extraHourPaise'
  | 'driverAllowanceMode'
  | 'driverAllowancePaise'
  | 'nightChargePaise'
  | 'waitingFreeMinutes'
  | 'waitingPerMinutePaise'
  | 'tollPolicy'
  | 'tollPaise'
  | 'parkingPolicy'
  | 'parkingPaise'
  | 'permitPolicy'
  | 'permitPaise'
  | 'minimumFarePaise'
> & {
  /** Resolved from the rule or the platform setting (never null here). */
  taxRateBp: number;
  nightStart: string;
  nightEnd: string;
};

/** Minutes since local midnight for `HH:MM[:SS]`. */
function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/** Minutes since midnight of `at` in IST. */
function localMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PRICING_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/** Whether `at` falls in [start, end) local time; the window may cross midnight. */
export function inNightWindow(at: Date, start: string, end: string): boolean {
  const now = localMinutes(at);
  const s = minutesOf(start);
  const e = minutesOf(end);
  if (s === e) return false;
  return s < e ? now >= s && now < e : now >= s || now < e;
}

const paise = (value: number) => Math.round(value);

/**
 * `km` × `ratePaise`, exact to the paisa: distances are taken to 0.01 km and
 * multiplied as integers, so 12.37 km × 1250 is 15462.5 → 15463, not
 * 15462.4999… → 15462 as floating point would give.
 */
const kmCharge = (km: number, ratePaise: number) =>
  Math.round((Math.round(km * 100) * ratePaise) / 100);

/**
 * The fare for one trip under one pricing rule (SRS §11):
 * base + distance + driver allowance + night + toll + parking + permit
 * + extra km/hours, raised to the minimum fare, − discount, + GST on the rest.
 *
 * Pure: no clock, no database. Amounts are integer paise; fractional
 * kilometres are charged pro rata and rounded to the paisa.
 */
export function calculateFare(rule: FareRule, input: FareInput): FareBreakdown {
  if (!(input.distanceKm >= 0) || !Number.isFinite(input.distanceKm)) {
    throw new RangeError('distanceKm must be a non-negative number');
  }
  const days = Math.max(1, Math.ceil(input.days ?? 1));
  const lines: FareLine[] = [];
  const add = (code: FareLineCode, label: string, amount: number) => {
    if (amount !== 0) lines.push({ code, label, amountPaise: paise(amount) });
  };

  let billableKm = input.distanceKm;
  add('base_fare', 'Base Fare', rule.baseFarePaise);

  if (rule.method === 'per_km') {
    billableKm = Math.max(input.distanceKm, rule.minKmPerDay * days);
    const chargeableKm = Math.max(0, billableKm - rule.includedKm);
    add(
      'distance_charge',
      'Distance Charge',
      kmCharge(chargeableKm, rule.perKmPaise),
    );
  } else {
    // fixed and package: the base fare covers `included_km` (0 = unlimited for fixed).
    if (rule.includedKm > 0) {
      const extraKm = Math.max(0, input.distanceKm - rule.includedKm);
      add('extra_km', 'Extra KM', kmCharge(extraKm, rule.extraKmPaise));
    }
    if (rule.method === 'package' && rule.packageHours && input.hours) {
      const extraHours = Math.max(
        0,
        Math.ceil(input.hours) - rule.packageHours,
      );
      add('extra_hours', 'Extra Hours', extraHours * rule.extraHourPaise);
    }
  }

  if (rule.driverAllowanceMode === 'charged') {
    add(
      'driver_allowance',
      'Driver Allowance',
      rule.driverAllowancePaise * days,
    );
  }

  const night =
    rule.nightChargePaise > 0 &&
    inNightWindow(input.pickupAt, rule.nightStart, rule.nightEnd);
  if (night) add('night_charge', 'Night Charge', rule.nightChargePaise);

  if (rule.tollPolicy === 'included') add('toll', 'Toll', rule.tollPaise);
  if (rule.parkingPolicy === 'included')
    add('parking', 'Parking', rule.parkingPaise);
  if (rule.permitPolicy === 'included') {
    add('permit', 'State / Permit Charges', rule.permitPaise);
  }

  let subtotal = lines.reduce((sum, l) => sum + l.amountPaise, 0);
  if (subtotal < rule.minimumFarePaise) {
    add(
      'minimum_fare_adjustment',
      'Minimum Fare Adjustment',
      rule.minimumFarePaise - subtotal,
    );
    subtotal = rule.minimumFarePaise;
  }

  const discount = Math.min(
    Math.max(0, paise(input.discountPaise ?? 0)),
    subtotal,
  );
  add('discount', 'Discount', -discount);
  const tax = paise(((subtotal - discount) * rule.taxRateBp) / 10_000);
  add('tax', 'Taxes', tax);

  return {
    lines,
    subtotalPaise: subtotal,
    discountPaise: discount,
    taxPaise: tax,
    taxRateBp: rule.taxRateBp,
    totalPaise: subtotal - discount + tax,
    details: {
      method: rule.method,
      billableKm,
      includedKm: rule.includedKm,
      extraKmRatePaise:
        rule.method === 'per_km' ? rule.perKmPaise : rule.extraKmPaise,
      driverAllowance: {
        mode: rule.driverAllowanceMode,
        perDayPaise:
          rule.driverAllowanceMode === 'charged'
            ? rule.driverAllowancePaise
            : 0,
      },
      nightChargeApplied: night,
      waiting:
        rule.waitingPerMinutePaise > 0
          ? {
              freeMinutes: rule.waitingFreeMinutes,
              perMinutePaise: rule.waitingPerMinutePaise,
            }
          : null,
      toll: rule.tollPolicy,
      parking: rule.parkingPolicy,
      permit: rule.permitPolicy,
    },
  };
}

/**
 * The same fare with a different discount (coupons, PRICE-011): replaces the
 * discount line and works out GST on the rest again, exactly as
 * `calculateFare` would with that `discountPaise`.
 */
export function withDiscount(
  fare: FareBreakdown,
  discountPaise: number,
): FareBreakdown {
  const discount = Math.min(
    Math.max(0, paise(discountPaise)),
    fare.subtotalPaise,
  );
  const lines = fare.lines.filter(
    (l) => l.code !== 'discount' && l.code !== 'tax',
  );
  if (discount !== 0) {
    lines.push({ code: 'discount', label: 'Discount', amountPaise: -discount });
  }
  const tax = paise(
    ((fare.subtotalPaise - discount) * fare.taxRateBp) / 10_000,
  );
  if (tax !== 0) lines.push({ code: 'tax', label: 'Taxes', amountPaise: tax });
  return {
    ...fare,
    lines,
    discountPaise: discount,
    taxPaise: tax,
    totalPaise: fare.subtotalPaise - discount + tax,
  };
}
