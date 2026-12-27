import { randomInt } from 'node:crypto';

export interface PayoutTerms {
  model: string;
  commissionBp: number | null;
  fixedPayoutPaise: number | null;
  minimumPayoutPaise: number;
}

/**
 * What the vendor earns from one trip. `farePaise` is the fare excluding GST
 * (GoCabxi keeps the GST and pays it to the government). Commission comes off
 * the fare, or the vendor gets the fixed payout; never less than the minimum
 * payout. Tolls and parking the driver paid are reimbursed in full.
 */
export function vendorPayout(
  farePaise: number,
  reimbursementsPaise: number,
  terms: PayoutTerms,
): { commissionPaise: number; payoutPaise: number } {
  let tripPayout =
    terms.model === 'fixed_payout'
      ? (terms.fixedPayoutPaise ?? 0)
      : farePaise -
        Math.round((farePaise * (terms.commissionBp ?? 0)) / 10_000);
  tripPayout = Math.max(tripPayout, terms.minimumPayoutPaise, 0);
  return {
    commissionPaise: farePaise - tripPayout,
    payoutPaise: tripPayout + reimbursementsPaise,
  };
}

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** e.g. `STL-7KQ4M2`; callers retry on a collision. */
export function newSettlementReference(): string {
  let code = '';
  for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `STL-${code}`;
}
