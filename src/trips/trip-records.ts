import { randomInt } from 'node:crypto';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { tripEvents, trips, type Trip } from '../database/schema.js';

type Tx = PgAsyncDatabase<any, any>;

export const newStartOtp = () => String(randomInt(0, 10_000)).padStart(4, '0');

/**
 * Called inside dispatch's transaction when a driver is assigned: creates the
 * booking's trip, or resets it for the new driver and vehicle, with a fresh
 * start OTP.
 */
export async function upsertTripForAssignment(
  tx: Tx,
  input: {
    bookingId: string;
    driverId: string;
    vehicleId: string;
    actorUserId?: string;
  },
): Promise<void> {
  const [trip] = await tx
    .insert(trips)
    .values({
      bookingId: input.bookingId,
      driverId: input.driverId,
      vehicleId: input.vehicleId,
      startOtp: newStartOtp(),
    })
    .onConflictDoUpdate({
      target: trips.bookingId,
      set: {
        driverId: input.driverId,
        vehicleId: input.vehicleId,
        status: 'assigned',
        startOtp: newStartOtp(),
        startOtpAttempts: 0,
        confirmedAt: null,
        enRouteAt: null,
        arrivedAt: null,
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: trips.id });
  await tx.insert(tripEvents).values({
    tripId: trip.id,
    type: 'assigned',
    actorUserId: input.actorUserId ?? null,
    actorType: 'system',
    note: `Driver ${input.driverId} with vehicle ${input.vehicleId}`,
  });
}

/** When the assignment ends before the trip starts (release, reassign, cancel). */
export async function cancelTrip(
  tx: Tx,
  bookingId: string,
  reason: string,
): Promise<void> {
  const [trip] = await tx
    .update(trips)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(trips.bookingId, bookingId),
        notInArray(trips.status, ['started', 'completed', 'cancelled']),
      ),
    )
    .returning({ id: trips.id });
  if (trip) {
    await tx.insert(tripEvents).values({
      tripId: trip.id,
      type: 'cancelled',
      note: reason,
      actorType: 'system',
    });
  }
}

/** What the customer sees of their trip: the start code only until it starts. */
export function tripSummary(t: Trip) {
  const live = ['assigned', 'confirmed', 'en_route', 'arrived'].includes(
    t.status,
  );
  return {
    status: t.status,
    /** Give this to the driver to start the trip. */
    startOtp: live ? t.startOtp : null,
    arrivedAt: t.arrivedAt,
    startedAt: t.startedAt,
    completedAt: t.completedAt,
  };
}
