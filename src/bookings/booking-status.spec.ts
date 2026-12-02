import {
  canTransition,
  isBackward,
  newBookingReference,
  TRANSITIONS,
  type BookingStatus,
} from './booking-status.js';

describe('booking status', () => {
  it('follows the SRS lifecycle forward', () => {
    const path: BookingStatus[] = [
      'pending_payment',
      'payment_confirmed',
      'confirmed',
      'vendor_offered',
      'vendor_accepted',
      'driver_assigned',
      'driver_reached',
      'trip_started',
      'trip_completed',
      'invoice_generated',
      'settled',
    ];
    for (let i = 1; i < path.length; i++) {
      expect(canTransition(path[i - 1], path[i])).toBe(true);
    }
  });

  it('refuses skipped steps and moves out of final states', () => {
    expect(canTransition('pending_payment', 'confirmed')).toBe(false);
    expect(canTransition('confirmed', 'driver_assigned')).toBe(false);
    expect(canTransition('cancelled', 'confirmed')).toBe(false);
    expect(canTransition('settled', 'cancelled')).toBe(false);
  });

  it('cannot cancel once the trip has started', () => {
    for (const s of [
      'trip_started',
      'trip_completed',
      'invoice_generated',
      'settled',
    ] as const) {
      expect(canTransition(s, 'cancelled')).toBe(false);
    }
  });

  it('allows the recovery paths, which count as backward', () => {
    expect(canTransition('vendor_offered', 'confirmed')).toBe(true);
    expect(isBackward('vendor_offered', 'confirmed')).toBe(true);
    expect(canTransition('driver_assigned', 'vendor_accepted')).toBe(true);
    expect(isBackward('confirmed', 'cancelled')).toBe(false);
    expect(isBackward('confirmed', 'vendor_offered')).toBe(false);
  });

  it('every target is a known status', () => {
    const all = Object.keys(TRANSITIONS);
    for (const targets of Object.values(TRANSITIONS)) {
      for (const t of targets) expect(all).toContain(t);
    }
  });

  it('makes readable references', () => {
    const refs = new Set(Array.from({ length: 200 }, newBookingReference));
    expect(refs.size).toBe(200);
    for (const r of refs) expect(r).toMatch(/^GCX-[2-9A-HJ-NP-Z]{6}$/);
  });
});
