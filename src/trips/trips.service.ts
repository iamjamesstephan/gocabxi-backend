import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { BillingService } from '../billing/billing.service.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { toPaise, toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  drivers,
  tripEvents,
  trips,
  vehicles,
  type Booking,
  type Trip,
} from '../database/schema.js';
import type {
  CompleteTripDto,
  LocationDto,
  OpsCompleteTripDto,
  TripExceptionDto,
} from './trips.dto.js';

type Tx = PgAsyncDatabase<any, any>;
type TripStatus = Trip['status'];

/** Wrong start codes allowed before Operations must start the trip. */
export const MAX_OTP_ATTEMPTS = 5;

/** Which trip steps may follow which (SRS §18). */
const NEXT: Record<string, TripStatus[]> = {
  confirm: ['assigned'],
  en_route: ['assigned', 'confirmed'],
  arrived: ['assigned', 'confirmed', 'en_route'],
  start: ['arrived'],
  complete: ['started'],
};

const sameCode = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Trip execution (SRS §18): the driver confirms, travels, arrives, starts with
 * the customer's code and completes; the booking follows (driver_reached,
 * trip_started, trip_completed). Operations handle exceptions and can start or
 * complete with a reason.
 */
@Injectable()
export class TripsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly bookingsService: BookingsService,
    private readonly billing: BillingService,
  ) {}

  // --- Driver -----------------------------------------------------------------------

  async confirm(user: AuthUser, reference: string) {
    await this.driverStep(user, reference, 'confirm', async (tx, trip) => {
      await this.setStatus(tx, trip, 'confirmed', { confirmedAt: new Date() });
    });
    return this.driverView(user, reference);
  }

  async enRoute(user: AuthUser, reference: string, at: LocationDto) {
    await this.driverStep(user, reference, 'en_route', async (tx, trip) => {
      await this.setStatus(tx, trip, 'en_route', { enRouteAt: new Date() }, at);
    });
    return this.driverView(user, reference);
  }

  /** Reached the pickup (DRV-APP-006): the booking becomes driver_reached. */
  async arrived(user: AuthUser, reference: string, at: LocationDto) {
    await this.driverStep(
      user,
      reference,
      'arrived',
      async (tx, trip, booking) => {
        await this.setStatus(
          tx,
          trip,
          'arrived',
          { arrivedAt: new Date() },
          at,
        );
        await this.bookingsService.move(tx, booking.id, 'driver_reached', {
          type: 'driver',
          user,
          reason: 'Driver reached pickup',
        });
      },
    );
    return this.driverView(user, reference);
  }

  /**
   * Starts with the customer's 4-digit code (DRV-APP-007/008). Wrong codes are
   * counted; after 5, Operations must start the trip.
   */
  async start(
    user: AuthUser,
    reference: string,
    input: { otp: string; odometerKm?: number } & LocationDto,
  ) {
    const result = await this.driverStep(
      user,
      reference,
      'start',
      async (tx, trip, booking) => {
        if (trip.startOtpAttempts >= MAX_OTP_ATTEMPTS) return 'locked';
        if (!sameCode(trip.startOtp, input.otp)) {
          await tx
            .update(trips)
            .set({ startOtpAttempts: trip.startOtpAttempts + 1 })
            .where(eq(trips.id, trip.id));
          return 'wrong';
        }
        await this.begin(tx, trip, booking, { type: 'driver', user }, input);
        return 'ok';
      },
    );
    if (result === 'locked') {
      throw new HttpException(
        'Too many wrong codes. Ask Operations to start the trip.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (result === 'wrong') throw new BadRequestException('Wrong start code');
    return this.driverView(user, reference);
  }

  /** Ends the trip with distance and expenses (DRV-APP-010/011). */
  async complete(user: AuthUser, reference: string, input: CompleteTripDto) {
    await this.driverStep(
      user,
      reference,
      'complete',
      async (tx, trip, booking) => {
        await this.finish(tx, trip, booking, { type: 'driver', user }, input);
      },
    );
    return this.driverView(user, reference);
  }

  /** Breakdown, delay, customer issue… (SRS §18 Exception): flagged for Operations. */
  async reportException(
    user: AuthUser,
    reference: string,
    input: TripExceptionDto,
  ) {
    await this.driverStep(user, reference, 'exception', async (tx, trip) => {
      await tx
        .update(trips)
        .set({ hasOpenException: true })
        .where(eq(trips.id, trip.id));
      await this.event(
        tx,
        trip.id,
        `exception:${input.type}`,
        { type: 'driver', user },
        input,
        input.note,
      );
    });
    return this.driverView(user, reference);
  }

  /** The driver's view of one trip: no start code (the customer has it). */
  async driverView(user: AuthUser, reference: string) {
    const { trip, booking } = await this.forDriver(this.db, user, reference);
    return { ...this.view(trip, booking), events: await this.events(trip.id) };
  }

  // --- Operations ---------------------------------------------------------------------

  async list(filter: { status?: string; openException?: boolean }) {
    const rows = await this.db
      .select({
        trip: trips,
        booking: bookings,
        driver: drivers.fullName,
        registration: vehicles.registrationNumber,
      })
      .from(trips)
      .innerJoin(bookings, eq(bookings.id, trips.bookingId))
      .innerJoin(drivers, eq(drivers.id, trips.driverId))
      .innerJoin(vehicles, eq(vehicles.id, trips.vehicleId))
      .where(
        and(
          filter.status
            ? eq(trips.status, filter.status as TripStatus)
            : undefined,
          filter.openException ? eq(trips.hasOpenException, true) : undefined,
        ),
      )
      .orderBy(desc(trips.updatedAt))
      .limit(200);
    return rows.map((r) => ({
      ...this.view(r.trip, r.booking),
      driver: r.driver,
      registrationNumber: r.registration,
    }));
  }

  async getForStaff(reference: string) {
    const { trip, booking } = await this.byReference(this.db, reference);
    return { ...this.view(trip, booking), events: await this.events(trip.id) };
  }

  async resolveException(reference: string, user: AuthUser, note: string) {
    await this.db.transaction(async (tx) => {
      const { trip } = await this.byReference(tx, reference, true);
      if (!trip.hasOpenException)
        throw new ConflictException('This trip has no open exception');
      await tx
        .update(trips)
        .set({ hasOpenException: false })
        .where(eq(trips.id, trip.id));
      await this.event(
        tx,
        trip.id,
        'exception_resolved',
        { type: 'staff', user },
        {},
        note,
      );
    });
    return this.getForStaff(reference);
  }

  /** Authorised start without the code (DRV-APP-007: "or authorized start validation"). */
  async opsStart(reference: string, user: AuthUser, reason: string) {
    await this.db.transaction(async (tx) => {
      const { trip, booking } = await this.byReference(tx, reference, true);
      if (
        !['assigned', 'confirmed', 'en_route', 'arrived'].includes(trip.status)
      ) {
        throw new ConflictException(`A ${trip.status} trip cannot be started`);
      }
      let current = booking;
      if (current.status === 'driver_assigned') {
        current = await this.bookingsService.move(
          tx,
          booking.id,
          'driver_reached',
          {
            type: 'staff',
            user,
            reason,
          },
        );
      }
      await this.begin(tx, trip, current, { type: 'staff', user, reason }, {});
      await recordAudit(tx, {
        action: 'bookings.edit',
        module: 'bookings',
        actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
        entityType: 'booking',
        entityId: booking.id,
        newValue: { trip: 'started without start code' },
        reason,
      });
    });
    return this.getForStaff(reference);
  }

  async opsComplete(
    reference: string,
    user: AuthUser,
    input: OpsCompleteTripDto,
  ) {
    await this.db.transaction(async (tx) => {
      const { trip, booking } = await this.byReference(tx, reference, true);
      if (trip.status !== 'started')
        throw new ConflictException(
          `A ${trip.status} trip cannot be completed`,
        );
      await this.finish(
        tx,
        trip,
        booking,
        { type: 'staff', user, reason: input.reason },
        input,
      );
      await recordAudit(tx, {
        action: 'bookings.edit',
        module: 'bookings',
        actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
        entityType: 'booking',
        entityId: booking.id,
        newValue: { trip: 'completed by Operations' },
        reason: input.reason,
      });
    });
    return this.getForStaff(reference);
  }

  // --- Helpers ------------------------------------------------------------------------

  /** Locks the driver's trip, checks the step is allowed, runs it in one transaction. */
  private async driverStep<T>(
    user: AuthUser,
    reference: string,
    step: keyof typeof NEXT | 'exception',
    fn: (tx: Tx, trip: Trip, booking: Booking) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (tx) => {
      const { trip, booking } = await this.forDriver(tx, user, reference, true);
      const allowed =
        step === 'exception'
          ? !['completed', 'cancelled'].includes(trip.status)
          : NEXT[step].includes(trip.status);
      if (!allowed)
        throw new ConflictException(`A ${trip.status} trip cannot do that`);
      return fn(tx, trip, booking);
    });
  }

  private async begin(
    tx: Tx,
    trip: Trip,
    booking: Booking,
    actor: { type: 'driver' | 'staff'; user: AuthUser; reason?: string },
    input: { odometerKm?: number } & LocationDto,
  ) {
    await this.setStatus(
      tx,
      trip,
      'started',
      { startedAt: new Date(), startOdometerKm: input.odometerKm ?? null },
      input,
      actor,
    );
    await this.bookingsService.move(tx, booking.id, 'trip_started', {
      ...actor,
      reason: actor.reason ?? 'Trip started with the customer code',
    });
    await tx
      .update(drivers)
      .set({ availability: 'on_trip' })
      .where(eq(drivers.id, trip.driverId));
  }

  private async finish(
    tx: Tx,
    trip: Trip,
    booking: Booking,
    actor: { type: 'driver' | 'staff'; user: AuthUser; reason?: string },
    input: CompleteTripDto,
  ) {
    if (
      input.odometerKm !== undefined &&
      trip.startOdometerKm !== null &&
      input.odometerKm < trip.startOdometerKm
    ) {
      throw new BadRequestException('odometerKm is below the start reading');
    }
    const actualKm =
      input.odometerKm !== undefined && trip.startOdometerKm !== null
        ? input.odometerKm - trip.startOdometerKm
        : (input.actualKm ?? null);
    await this.setStatus(
      tx,
      trip,
      'completed',
      {
        completedAt: new Date(),
        endOdometerKm: input.odometerKm ?? null,
        actualKm,
        waitingMinutes: input.waitingMinutes ?? null,
        tollPaise: input.toll !== undefined ? toPaise(input.toll) : null,
        parkingPaise:
          input.parking !== undefined ? toPaise(input.parking) : null,
        otherExpensesPaise:
          input.otherExpenses !== undefined
            ? toPaise(input.otherExpenses)
            : null,
        completionNotes: input.notes?.trim() || null,
      },
      input,
      actor,
    );
    await this.bookingsService.move(tx, booking.id, 'trip_completed', {
      ...actor,
      reason: actor.reason ?? 'Trip completed',
    });
    // Final fare now; the invoice too if nothing is left to pay.
    await this.billing.onTripCompleted(tx, booking.id);
    await tx
      .update(drivers)
      .set({ availability: 'available' })
      .where(eq(drivers.id, trip.driverId));
  }

  private async setStatus(
    tx: Tx,
    trip: Trip,
    to: TripStatus,
    fields: Partial<typeof trips.$inferInsert>,
    at: LocationDto = {},
    actor?: { type: 'driver' | 'staff'; user: AuthUser; reason?: string },
  ) {
    await tx
      .update(trips)
      .set({ ...fields, status: to })
      .where(eq(trips.id, trip.id));
    await this.event(
      tx,
      trip.id,
      to,
      actor ?? { type: 'driver' },
      at,
      actor?.reason,
    );
  }

  private async event(
    tx: Tx,
    tripId: string,
    type: string,
    actor: { type: 'driver' | 'staff'; user?: AuthUser },
    at: LocationDto,
    note?: string,
  ) {
    await tx.insert(tripEvents).values({
      tripId,
      type,
      latitude: at.latitude ?? null,
      longitude: at.longitude ?? null,
      note: note ?? null,
      actorUserId: actor.user?.id ?? null,
      actorType: actor.type,
    });
  }

  /** The signed-in driver's current (not cancelled) trip for a booking. */
  private async forDriver(
    db: Tx,
    user: AuthUser,
    reference: string,
    lock = false,
  ) {
    const query = db
      .select({ trip: trips, booking: bookings })
      .from(trips)
      .innerJoin(bookings, eq(bookings.id, trips.bookingId))
      .innerJoin(drivers, eq(drivers.id, trips.driverId))
      .where(
        and(eq(bookings.reference, reference), eq(drivers.userId, user.id)),
      );
    const [row] = lock ? await query.for('update', { of: trips }) : await query;
    if (!row || row.trip.status === 'cancelled')
      throw new NotFoundException('Trip not found');
    return row;
  }

  private async byReference(db: Tx, reference: string, lock = false) {
    const query = db
      .select({ trip: trips, booking: bookings })
      .from(trips)
      .innerJoin(bookings, eq(bookings.id, trips.bookingId))
      .where(eq(bookings.reference, reference));
    const [row] = lock ? await query.for('update', { of: trips }) : await query;
    if (!row) throw new NotFoundException('Trip not found');
    return row;
  }

  private async events(tripId: string) {
    const rows = await this.db
      .select()
      .from(tripEvents)
      .where(eq(tripEvents.tripId, tripId))
      .orderBy(asc(tripEvents.createdAt));
    return rows.map((e) => ({
      type: e.type,
      latitude: e.latitude,
      longitude: e.longitude,
      note: e.note,
      actorType: e.actorType,
      at: e.createdAt,
    }));
  }

  private view(t: Trip, b: Booking) {
    return {
      reference: b.reference,
      bookingStatus: b.status,
      status: t.status,
      driverId: t.driverId,
      vehicleId: t.vehicleId,
      pickupAt: b.pickupAt,
      confirmedAt: t.confirmedAt,
      enRouteAt: t.enRouteAt,
      arrivedAt: t.arrivedAt,
      startedAt: t.startedAt,
      completedAt: t.completedAt,
      startOdometerKm: t.startOdometerKm,
      endOdometerKm: t.endOdometerKm,
      actualKm: t.actualKm,
      quotedKm: b.distanceKm,
      waitingMinutes: t.waitingMinutes,
      toll: t.tollPaise === null ? null : toRupees(t.tollPaise),
      parking: t.parkingPaise === null ? null : toRupees(t.parkingPaise),
      otherExpenses:
        t.otherExpensesPaise === null ? null : toRupees(t.otherExpensesPaise),
      completionNotes: t.completionNotes,
      hasOpenException: t.hasOpenException,
      startOtpAttemptsLeft: Math.max(0, MAX_OTP_ATTEMPTS - t.startOtpAttempts),
    };
  }
}
