import { and, desc, eq, gt, isNull, lte, or } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import {
  bookings,
  driverAssignments,
  vendorCommercialTerms,
  vendorEarnings,
  type Invoice,
  type VendorEarning,
} from '../database/schema.js';
import { vendorPayout } from './payout-math.js';

type Tx = PgAsyncDatabase<any, any>;

/** The vendor's commercial terms in effect at `at`, if any. */
export async function termsAt(tx: Tx, vendorId: string, at: Date) {
  const [terms] = await tx
    .select()
    .from(vendorCommercialTerms)
    .where(
      and(
        eq(vendorCommercialTerms.vendorId, vendorId),
        lte(vendorCommercialTerms.effectiveFrom, at),
        or(
          isNull(vendorCommercialTerms.effectiveUntil),
          gt(vendorCommercialTerms.effectiveUntil, at),
        ),
      ),
    )
    .orderBy(desc(vendorCommercialTerms.effectiveFrom))
    .limit(1);
  return terms ?? null;
}

/**
 * Inside the invoice transaction: what the vendor who ran the trip earns,
 * under the terms in effect at pickup. Without terms it waits `on_hold` and is
 * worked out again when Finance next settles that vendor.
 */
export async function recordEarning(tx: Tx, invoice: Invoice): Promise<void> {
  const [row] = await tx
    .select({
      vendorId: driverAssignments.vendorId,
      pickupAt: bookings.pickupAt,
      fareSnapshot: bookings.fareSnapshot,
    })
    .from(driverAssignments)
    .innerJoin(bookings, eq(bookings.id, driverAssignments.bookingId))
    .where(eq(driverAssignments.bookingId, invoice.bookingId))
    .orderBy(
      desc(driverAssignments.isActive),
      desc(driverAssignments.assignedAt),
    )
    .limit(1);
  if (!row) return; // no vendor ran it (should not happen for a completed trip)
  const terms = await termsAt(tx, row.vendorId, row.pickupAt);
  // Coupons are GoCabxi's: the vendor is paid on the fare before the discount.
  const discountPaise =
    (row.fareSnapshot as { fare?: { discountPaise?: number } }).fare
      ?.discountPaise ?? 0;
  const farePaise = invoice.taxablePaise + discountPaise;
  const amounts = terms
    ? vendorPayout(farePaise, invoice.nonTaxablePaise, terms)
    : { commissionPaise: 0, payoutPaise: 0 };
  await tx
    .insert(vendorEarnings)
    .values({
      bookingId: invoice.bookingId,
      vendorId: row.vendorId,
      invoiceId: invoice.id,
      farePaise,
      reimbursementsPaise: invoice.nonTaxablePaise,
      ...amounts,
      terms: terms ? termsSnapshot(terms) : null,
      status: terms ? 'pending' : 'on_hold',
    })
    .onConflictDoNothing();
}

/** Works out an on-hold earning again, once the vendor has terms. */
export async function releaseOnHold(
  tx: Tx,
  earning: VendorEarning,
): Promise<boolean> {
  const [b] = await tx
    .select({ pickupAt: bookings.pickupAt })
    .from(bookings)
    .where(eq(bookings.id, earning.bookingId));
  const terms = await termsAt(tx, earning.vendorId, b.pickupAt);
  if (!terms) return false;
  await tx
    .update(vendorEarnings)
    .set({
      ...vendorPayout(earning.farePaise, earning.reimbursementsPaise, terms),
      terms: termsSnapshot(terms),
      status: 'pending',
    })
    .where(eq(vendorEarnings.id, earning.id));
  return true;
}

const termsSnapshot = (t: typeof vendorCommercialTerms.$inferSelect) => ({
  id: t.id,
  model: t.model,
  commissionBp: t.commissionBp,
  fixedPayoutPaise: t.fixedPayoutPaise,
  minimumPayoutPaise: t.minimumPayoutPaise,
});
