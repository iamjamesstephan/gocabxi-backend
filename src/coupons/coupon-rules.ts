import { randomInt } from 'node:crypto';

/** The parts of a coupon that decide its discount (kept in the booking's fare snapshot). */
export interface CouponTerms {
  id: string;
  code: string;
  name: string;
  discountType: 'percent' | 'fixed';
  percentBp: number | null;
  amountPaise: number | null;
  maxDiscountPaise: number | null;
}

export interface AppliedCoupon extends CouponTerms {
  discountPaise: number;
}

/** One coupon's discount on `basePaise` (fare before discount and GST). */
export function couponDiscount(c: CouponTerms, basePaise: number): number {
  const raw =
    c.discountType === 'percent'
      ? Math.round((basePaise * (c.percentBp ?? 0)) / 10_000)
      : (c.amountPaise ?? 0);
  const capped =
    c.maxDiscountPaise !== null && c.maxDiscountPaise !== undefined
      ? Math.min(raw, c.maxDiscountPaise)
      : raw;
  return Math.max(0, Math.min(capped, basePaise));
}

/**
 * Several coupons in turn, each on what the previous ones left, so stacked
 * coupons never discount more than the fare.
 */
export function applyCoupons(
  list: CouponTerms[],
  subtotalPaise: number,
): { coupons: AppliedCoupon[]; discountPaise: number } {
  let left = subtotalPaise;
  const coupons = list.map((c) => {
    const discountPaise = couponDiscount(c, left);
    left -= discountPaise;
    return { ...c, discountPaise };
  });
  return { coupons, discountPaise: subtotalPaise - left };
}

/** Codes are case-insensitive: stored and compared in capitals, no spaces. */
export const normalizeCode = (code: string) =>
  code.trim().toUpperCase().replace(/\s+/g, '');

export const CODE_PATTERN = /^[A-Z0-9_-]{3,30}$/;

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** e.g. `GO7KQ4M2`, when Marketing doesn't choose a code. */
export function randomCode(prefix = 'GO'): string {
  let code = prefix;
  for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}
