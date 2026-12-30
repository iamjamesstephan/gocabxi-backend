import { randomInt } from 'node:crypto';

export type BookingStatus =
  | 'pending_approval'
  | 'pending_payment'
  | 'payment_confirmed'
  | 'confirmed'
  | 'vendor_offered'
  | 'vendor_accepted'
  | 'driver_assigned'
  | 'driver_reached'
  | 'trip_started'
  | 'trip_completed'
  | 'invoice_generated'
  | 'settled'
  | 'cancelled';

/**
 * The allowed moves (SRS §10.1, BR-018). Backward moves are the recovery paths
 * the SRS describes: an offer that fails goes back to `confirmed` for the next
 * vendor; a vendor that loses its driver goes back to `vendor_accepted`.
 */
export const TRANSITIONS: Record<BookingStatus, readonly BookingStatus[]> = {
  // A company approver decides; postpaid goes straight to confirmed.
  pending_approval: ['pending_payment', 'confirmed', 'cancelled'],
  pending_payment: ['payment_confirmed', 'cancelled'],
  payment_confirmed: ['confirmed', 'cancelled'],
  confirmed: ['vendor_offered', 'cancelled'],
  vendor_offered: ['vendor_accepted', 'confirmed', 'cancelled'],
  vendor_accepted: ['driver_assigned', 'confirmed', 'cancelled'],
  driver_assigned: ['driver_reached', 'vendor_accepted', 'cancelled'],
  driver_reached: ['trip_started', 'cancelled'],
  trip_started: ['trip_completed'],
  trip_completed: ['invoice_generated'],
  invoice_generated: ['settled'],
  settled: [],
  cancelled: [],
};

/** Statuses that are past (the booking is done) or cancelled. */
export const COMPLETED_STATUSES: readonly BookingStatus[] = [
  'trip_completed',
  'invoice_generated',
  'settled',
];

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** A move back along the lifecycle (needs a reason). */
export function isBackward(from: BookingStatus, to: BookingStatus): boolean {
  const order = Object.keys(TRANSITIONS);
  return to !== 'cancelled' && order.indexOf(to) < order.indexOf(from);
}

/** No 0/O or 1/I, so references read out over the phone unambiguously. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** e.g. `GCX-7KQ4M2`: 32⁶ ≈ 1 billion values; callers retry on a collision. */
export function newBookingReference(): string {
  let code = '';
  for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `GCX-${code}`;
}
