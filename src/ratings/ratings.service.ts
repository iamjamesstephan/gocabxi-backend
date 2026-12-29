import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  avg,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  sql,
  type SQL,
} from 'drizzle-orm';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  driverAssignments,
  drivers,
  supportTickets,
  trips,
  tripEvents,
  tripRatings,
  users,
  vehicles,
  vendors,
  type TripRating,
} from '../database/schema.js';
import { SupportService } from '../support/support.service.js';
import {
  ASPECTS,
  average,
  cleanRating,
  LOW_RATING,
  RATING_WINDOW_DAYS,
  TAGS,
  type RatingInput,
} from './rating-rules.js';

const DAY = 86_400_000;
/** Arrived within this many minutes of the pickup time counts as on time. */
const ON_TIME_GRACE_MINUTES = 10;
const RATED = ['trip_completed', 'invoice_generated', 'settled'];

export interface RatingFilter {
  driverId?: string;
  vendorId?: string;
  maxStars?: number;
  hidden?: boolean;
  from?: Date;
  to?: Date;
  limit?: number;
}

/**
 * Trip ratings (SRS CUS-APP-009, DRV-MGT-009): customers rate a completed
 * trip; drivers, vendors and the platform see the averages. A low rating
 * opens a support ticket.
 */
@Injectable()
export class RatingsService {
  private readonly logger = new Logger('Ratings');

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly support: SupportService,
  ) {}

  options() {
    return {
      stars: { min: 1, max: 5 },
      aspects: ASPECTS.map(([key, label]) => ({ key, label })),
      tags: TAGS.map(([key, label, tone]) => ({ key, label, tone })),
      windowDays: RATING_WINDOW_DAYS,
    };
  }

  /** The customer's rating of a booking, and whether they can still rate it. */
  async forCustomer(user: AuthUser, reference: string) {
    const { booking, trip } = await this.ratable(user, reference, false);
    const [rating] = await this.db
      .select()
      .from(tripRatings)
      .where(eq(tripRatings.bookingId, booking.id));
    const rateBy = trip?.completedAt
      ? new Date(trip.completedAt.getTime() + RATING_WINDOW_DAYS * DAY)
      : null;
    return {
      reference: booking.reference,
      canRate:
        RATED.includes(booking.status) &&
        !!rateBy &&
        rateBy > new Date() &&
        !rating?.hiddenAt,
      rateBy,
      rating: rating ? this.customerView(rating) : null,
    };
  }

  /** Rates the trip, or changes the rating, within the window after it ends. */
  async rate(user: AuthUser, reference: string, input: RatingInput) {
    const clean = cleanRating(input);
    const { booking, trip, assignment } = await this.ratable(
      user,
      reference,
      true,
    );
    const [existing] = await this.db
      .select()
      .from(tripRatings)
      .where(eq(tripRatings.bookingId, booking.id));
    if (existing?.hiddenAt) {
      throw new ConflictException(
        'This rating was removed by GoCabxi; contact support',
      );
    }
    const values = {
      bookingId: booking.id,
      customerUserId: user.id,
      driverId: trip!.driverId,
      vehicleId: trip!.vehicleId,
      vendorId: assignment?.vendorId ?? null,
      ...clean,
    };
    const [saved] = await this.db
      .insert(tripRatings)
      .values(values)
      .onConflictDoUpdate({
        target: tripRatings.bookingId,
        set: { ...clean, updatedAt: sql`now()` },
      })
      .returning();

    if (clean.stars <= LOW_RATING && !saved.supportTicketId) {
      await this.openTicket(user, booking.reference, saved).catch(
        (error: unknown) =>
          this.logger.error(
            `Could not open a ticket for the ${clean.stars}★ rating of ${booking.reference}`,
            error instanceof Error ? error.stack : String(error),
          ),
      );
    }
    const [row] = await this.db
      .select()
      .from(tripRatings)
      .where(eq(tripRatings.id, saved.id));
    return this.customerView(row);
  }

  // --- Driver and vendor ---------------------------------------------------------

  /** The driver's own performance (Driver UI §19). Comments without the customer's name. */
  async driverPerformance(user: AuthUser) {
    const [driver] = await this.db
      .select({ id: drivers.id })
      .from(drivers)
      .where(eq(drivers.userId, user.id));
    if (!driver) {
      throw new NotFoundException('You are not registered as a driver');
    }
    const [summary, trips_] = await Promise.all([
      this.summary(eq(tripRatings.driverId, driver.id)),
      this.driverTrips(driver.id),
    ]);
    const recent = await this.recent(eq(tripRatings.driverId, driver.id), 20);
    return {
      ...trips_,
      rating: summary,
      recent: recent.map(({ rating: r, reference }) => ({
        reference,
        stars: r.stars,
        aspects: r.aspects,
        tags: r.tags,
        comment: r.comment,
        at: r.createdAt,
      })),
    };
  }

  /** The vendor's drivers' ratings (Vendor UI §6 performance). */
  async forVendor(vendorId: string, driverId?: string) {
    const scope = and(
      eq(tripRatings.vendorId, vendorId),
      driverId ? eq(tripRatings.driverId, driverId) : undefined,
    )!;
    const [summary, byDriver, recent] = await Promise.all([
      this.summary(scope),
      this.db
        .select({
          driverId: drivers.id,
          name: drivers.fullName,
          average: avg(tripRatings.stars).mapWith(Number),
          ratings: count(),
          low: sql<number>`count(*) filter (where ${tripRatings.stars} <= ${LOW_RATING})`.mapWith(
            Number,
          ),
        })
        .from(tripRatings)
        .innerJoin(drivers, eq(drivers.id, tripRatings.driverId))
        .where(and(scope, isNull(tripRatings.hiddenAt)))
        .groupBy(drivers.id, drivers.fullName)
        .orderBy(drivers.fullName),
      this.recent(scope, 50),
    ]);
    return {
      ...summary,
      drivers: byDriver.map((d) => ({
        driverId: d.driverId,
        name: d.name,
        average: d.average === null ? null : Math.round(d.average * 10) / 10,
        ratings: d.ratings,
        lowRatings: d.low,
      })),
      recent: recent.map(({ rating: r, reference, driver }) => ({
        reference,
        driver,
        stars: r.stars,
        aspects: r.aspects,
        tags: r.tags,
        comment: r.comment,
        at: r.createdAt,
      })),
    };
  }

  // --- Support desk --------------------------------------------------------------

  async list(filter: RatingFilter) {
    const rows = await this.db
      .select({
        rating: tripRatings,
        reference: bookings.reference,
        customer: users.fullName,
        customerMobile: users.mobile,
        driver: drivers.fullName,
        vendor: vendors.displayName,
        registration: vehicles.registrationNumber,
        ticket: supportTickets.number,
      })
      .from(tripRatings)
      .innerJoin(bookings, eq(bookings.id, tripRatings.bookingId))
      .innerJoin(users, eq(users.id, tripRatings.customerUserId))
      .leftJoin(drivers, eq(drivers.id, tripRatings.driverId))
      .leftJoin(vendors, eq(vendors.id, tripRatings.vendorId))
      .leftJoin(vehicles, eq(vehicles.id, tripRatings.vehicleId))
      .leftJoin(
        supportTickets,
        eq(supportTickets.id, tripRatings.supportTicketId),
      )
      .where(
        and(
          filter.driverId
            ? eq(tripRatings.driverId, filter.driverId)
            : undefined,
          filter.vendorId
            ? eq(tripRatings.vendorId, filter.vendorId)
            : undefined,
          filter.maxStars ? lte(tripRatings.stars, filter.maxStars) : undefined,
          filter.hidden === undefined
            ? undefined
            : filter.hidden
              ? isNotNull(tripRatings.hiddenAt)
              : isNull(tripRatings.hiddenAt),
          filter.from ? gte(tripRatings.createdAt, filter.from) : undefined,
          filter.to ? lt(tripRatings.createdAt, filter.to) : undefined,
        ),
      )
      .orderBy(desc(tripRatings.createdAt))
      .limit(Math.min(filter.limit ?? 100, 500));
    return rows.map((r) => ({
      id: r.rating.id,
      reference: r.reference,
      customer: r.customer,
      customerMobile: r.customerMobile,
      driver: r.driver,
      vendor: r.vendor,
      registration: r.registration,
      stars: r.rating.stars,
      aspects: r.rating.aspects,
      tags: r.rating.tags,
      comment: r.rating.comment,
      supportTicket: r.ticket,
      hidden: r.rating.hiddenAt
        ? { at: r.rating.hiddenAt, reason: r.rating.hiddenReason }
        : null,
      at: r.rating.createdAt,
      updatedAt: r.rating.updatedAt,
    }));
  }

  /** Takes a rating out of the averages (abusive, or not the driver's fault). */
  async hide(id: string, reason: string, user: AuthUser) {
    await this.setHidden(id, user, reason);
    return (await this.list({ limit: 500 })).find((r) => r.id === id);
  }

  async restore(id: string, user: AuthUser) {
    await this.setHidden(id, user, null);
    return (await this.list({ limit: 500 })).find((r) => r.id === id);
  }

  // ---------------------------------------------------------------------------

  /** Average, count and 1–5 distribution of visible ratings matching `where`. */
  async summary(where: SQL) {
    const rows = await this.db
      .select({ stars: tripRatings.stars, n: count() })
      .from(tripRatings)
      .where(and(where, isNull(tripRatings.hiddenAt)))
      .groupBy(tripRatings.stars);
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<
      number,
      number
    >;
    let total = 0;
    let n = 0;
    for (const r of rows) {
      distribution[r.stars] = r.n;
      total += r.stars * r.n;
      n += r.n;
    }
    return { average: average(total, n), ratings: n, distribution };
  }

  private async recent(where: SQL, limit: number) {
    return this.db
      .select({
        rating: tripRatings,
        reference: bookings.reference,
        driver: drivers.fullName,
      })
      .from(tripRatings)
      .innerJoin(bookings, eq(bookings.id, tripRatings.bookingId))
      .leftJoin(drivers, eq(drivers.id, tripRatings.driverId))
      .where(and(where, isNull(tripRatings.hiddenAt)))
      .orderBy(desc(tripRatings.createdAt))
      .limit(limit);
  }

  /** Trips, completion, incidents and punctuality for the driver app. */
  private async driverTrips(driverId: string) {
    const [a] = await this.db
      .select({
        assigned:
          sql<number>`count(distinct ${driverAssignments.bookingId})`.mapWith(
            Number,
          ),
        cancelled:
          sql<number>`count(distinct ${driverAssignments.bookingId}) filter (where ${bookings.status} = 'cancelled')`.mapWith(
            Number,
          ),
      })
      .from(driverAssignments)
      .innerJoin(bookings, eq(bookings.id, driverAssignments.bookingId))
      .where(eq(driverAssignments.driverId, driverId));
    const [t] = await this.db
      .select({
        completed: count(),
        onTime:
          sql<number>`count(*) filter (where ${trips.arrivedAt} <= ${bookings.pickupAt} + make_interval(mins => ${ON_TIME_GRACE_MINUTES}))`.mapWith(
            Number,
          ),
        arrivals: sql<number>`count(${trips.arrivedAt})`.mapWith(Number),
        km: sql<number>`coalesce(sum(${trips.actualKm}), 0)`.mapWith(Number),
      })
      .from(trips)
      .innerJoin(bookings, eq(bookings.id, trips.bookingId))
      .where(and(eq(trips.driverId, driverId), eq(trips.status, 'completed')));
    const [x] = await this.db
      .select({ n: count() })
      .from(tripEvents)
      .innerJoin(trips, eq(trips.id, tripEvents.tripId))
      .where(
        and(eq(trips.driverId, driverId), eq(tripEvents.type, 'exception')),
      );
    const rate = (part: number, whole: number) =>
      whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
    return {
      trips: {
        assigned: a.assigned,
        completed: t.completed,
        cancelled: a.cancelled,
        completionRate: rate(t.completed, a.assigned),
        onTimeRate: rate(t.onTime, t.arrivals),
        km: Math.round(t.km),
        incidents: x.n,
      },
    };
  }

  private async ratable(user: AuthUser, reference: string, strict: boolean) {
    const [row] = await this.db
      .select({ booking: bookings, trip: trips })
      .from(bookings)
      .leftJoin(trips, eq(trips.bookingId, bookings.id))
      .where(
        and(
          eq(bookings.reference, reference),
          eq(bookings.customerUserId, user.id),
        ),
      );
    if (!row) throw new NotFoundException('Booking not found');
    const { booking, trip } = row;
    if (!strict) return { booking, trip, assignment: null };
    if (
      !RATED.includes(booking.status) ||
      !trip ||
      trip.status !== 'completed' ||
      !trip.completedAt
    ) {
      throw new ConflictException('A trip can be rated once it is completed');
    }
    if (Date.now() > trip.completedAt.getTime() + RATING_WINDOW_DAYS * DAY) {
      throw new ConflictException(
        `Trips can be rated within ${RATING_WINDOW_DAYS} days`,
      );
    }
    const [assignment] = await this.db
      .select({ vendorId: driverAssignments.vendorId })
      .from(driverAssignments)
      .where(
        and(
          eq(driverAssignments.bookingId, booking.id),
          eq(driverAssignments.isActive, true),
        ),
      );
    return { booking, trip: trip!, assignment: assignment ?? null };
  }

  private async openTicket(
    user: AuthUser,
    reference: string,
    rating: TripRating,
  ) {
    const tags = (rating.tags as string[])
      .map((t) => TAGS.find(([k]) => k === t)?.[1] ?? t)
      .join(', ');
    const ticket = await this.support.raise(
      user,
      {
        category: 'driver',
        subject: `${rating.stars}★ rating for ${reference}`,
        description: [
          `The customer rated this trip ${rating.stars} out of 5.`,
          tags ? `Tags: ${tags}.` : null,
          rating.comment ? `Comment: ${rating.comment}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
        bookingReference: reference,
      },
      { priority: 'high' },
    );
    const [found] = await this.db
      .select({ id: supportTickets.id })
      .from(supportTickets)
      .where(eq(supportTickets.number, ticket.number));
    await this.db
      .update(tripRatings)
      .set({ supportTicketId: found.id })
      .where(eq(tripRatings.id, rating.id));
  }

  private async setHidden(id: string, user: AuthUser, reason: string | null) {
    await this.db.transaction(async (tx) => {
      const [rating] = await tx
        .select()
        .from(tripRatings)
        .where(eq(tripRatings.id, id))
        .for('update');
      if (!rating) throw new NotFoundException('Rating not found');
      if (reason !== null && rating.hiddenAt) {
        throw new ConflictException('This rating is already hidden');
      }
      if (reason === null && !rating.hiddenAt) {
        throw new ConflictException('This rating is not hidden');
      }
      await tx
        .update(tripRatings)
        .set(
          reason === null
            ? { hiddenAt: null, hiddenBy: null, hiddenReason: null }
            : { hiddenAt: new Date(), hiddenBy: user.id, hiddenReason: reason },
        )
        .where(eq(tripRatings.id, id));
      await recordAudit(tx, {
        action: reason === null ? 'ratings.restore' : 'ratings.hide',
        module: 'support',
        actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
        entityType: 'trip_rating',
        entityId: id,
        previousValue: { hidden: !!rating.hiddenAt },
        newValue: { hidden: reason !== null },
        reason: reason ?? 'Restored',
      });
    });
  }

  private customerView(r: TripRating) {
    return {
      stars: r.stars,
      aspects: r.aspects,
      tags: r.tags,
      comment: r.comment,
      // The ticket number lets the customer follow it under Support.
      followUp: !!r.supportTicketId,
      ratedAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  /** Average stars per driver/vendor, for reports. */
  async averagesBy(
    column: 'driver' | 'vendor',
    ids: string[],
  ): Promise<Map<string, { average: number | null; ratings: number }>> {
    const out = new Map<string, { average: number | null; ratings: number }>();
    if (ids.length === 0) return out;
    const col =
      column === 'driver' ? tripRatings.driverId : tripRatings.vendorId;
    const rows = await this.db
      .select({
        id: col,
        total: sql<number>`sum(${tripRatings.stars})`.mapWith(Number),
        n: count(),
      })
      .from(tripRatings)
      .where(and(inArray(col, ids), isNull(tripRatings.hiddenAt)))
      .groupBy(col);
    for (const r of rows) {
      if (r.id) out.set(r.id, { average: average(r.total, r.n), ratings: r.n });
    }
    return out;
  }
}
