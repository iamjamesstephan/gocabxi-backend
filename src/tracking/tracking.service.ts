import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { vendorScope } from '../access/data-scope.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  driverAssignments,
  drivers,
  tripLocations,
  trips,
  vehicles,
  vendors,
  type Booking,
  type Trip,
} from '../database/schema.js';
import {
  etaMinutes,
  MAX_POINTS,
  pathKm,
  RETENTION_DAYS,
  STALE_AFTER_MINUTES,
  TRACKED,
  type TrackedStage,
} from './tracking-rules.js';

export interface LocationPoint {
  latitude: number;
  longitude: number;
  accuracy?: number;
  speed?: number;
  heading?: number;
  recordedAt?: string;
}

interface Place {
  address?: string;
  latitude?: number;
  longitude?: number;
}

const SWEEP_INTERVAL_MS = 60 * 60_000;
/** A phone clock a little ahead is fine; further ahead is wrong. */
const CLOCK_SKEW_MS = 2 * 60_000;
/** Points older than this in one upload are from a different trip stage. */
const MAX_POINT_AGE_MS = 24 * 3_600_000;
/** Most points returned in a trip's path. */
const MAX_PATH_POINTS = 5000;

const isTracked = (status: Trip['status']): status is TrackedStage =>
  (TRACKED as readonly string[]).includes(status);

/**
 * Live tracking (SRS OBJ-006, CUS-APP-005, VEN-009). The driver app sends GPS
 * points from setting off until the trip ends. Customers see the car only
 * while it is coming to them or on their trip; Operations and the vendor also
 * see the path afterwards, for disputes. Points are deleted after 90 days.
 */
@Injectable()
export class TrackingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrackingService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('TRACKING_SWEEP_ENABLED', 'true') === 'false')
      return;
    this.timer = setInterval(() => {
      this.deleteOld().catch((e: unknown) =>
        this.logger.error(
          `Location clean-up failed: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    }, SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // --- Driver app -------------------------------------------------------------------

  /** Records the points the app sends (one, or a batch kept while offline). */
  async record(user: AuthUser, reference: string, points: LocationPoint[]) {
    if (points.length === 0 || points.length > MAX_POINTS)
      throw new BadRequestException(`Send 1 to ${MAX_POINTS} points`);
    const now = Date.now();
    const rows = points.map((p) => {
      const at = p.recordedAt ? new Date(p.recordedAt) : new Date(now);
      if (at.getTime() > now + CLOCK_SKEW_MS)
        throw new BadRequestException('recordedAt is in the future');
      return { point: p, at };
    });
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ trip: trips })
        .from(trips)
        .innerJoin(bookings, eq(bookings.id, trips.bookingId))
        .innerJoin(drivers, eq(drivers.id, trips.driverId))
        .where(
          and(eq(bookings.reference, reference), eq(drivers.userId, user.id)),
        )
        .for('update', { of: trips });
      if (!row || row.trip.status === 'cancelled')
        throw new NotFoundException('Trip not found');
      const { trip } = row;
      if (!isTracked(trip.status))
        throw new ConflictException(
          'Location is shared only on the way to the pickup and during the trip',
        );
      const fresh = rows.filter(
        ({ at }) => now - at.getTime() <= MAX_POINT_AGE_MS,
      );
      if (fresh.length) {
        await tx.insert(tripLocations).values(
          fresh.map(({ point, at }) => ({
            tripId: trip.id,
            stage: trip.status,
            latitude: point.latitude,
            longitude: point.longitude,
            accuracyM: point.accuracy ?? null,
            speedKmh: point.speed ?? null,
            heading: point.heading ?? null,
            recordedAt: at,
          })),
        );
        const latest = fresh.reduce((a, b) => (b.at > a.at ? b : a));
        if (!trip.lastLocationAt || latest.at > trip.lastLocationAt) {
          await tx
            .update(trips)
            .set({
              lastLatitude: latest.point.latitude,
              lastLongitude: latest.point.longitude,
              lastHeading: latest.point.heading ?? null,
              lastSpeedKmh: latest.point.speed ?? null,
              lastLocationAt: latest.at,
            })
            .where(eq(trips.id, trip.id));
        }
      }
      return { recorded: fresh.length, skipped: rows.length - fresh.length };
    });
  }

  // --- Customer ---------------------------------------------------------------------

  /** Where the car is and when it arrives; driver details once assigned. */
  async forCustomer(user: AuthUser, reference: string) {
    const [booking] = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.reference, reference),
          eq(bookings.customerUserId, user.id),
        ),
      );
    if (!booking) throw new NotFoundException('Booking not found');
    const [row] = await this.db
      .select({
        trip: trips,
        driver: drivers.fullName,
        mobile: drivers.mobile,
        registration: vehicles.registrationNumber,
        make: vehicles.make,
        model: vehicles.model,
        color: vehicles.color,
      })
      .from(driverAssignments)
      .innerJoin(drivers, eq(drivers.id, driverAssignments.driverId))
      .innerJoin(vehicles, eq(vehicles.id, driverAssignments.vehicleId))
      .leftJoin(trips, eq(trips.bookingId, driverAssignments.bookingId))
      .where(
        and(
          eq(driverAssignments.bookingId, booking.id),
          eq(driverAssignments.isActive, true),
        ),
      );
    const trip = row?.trip ?? null;
    return {
      reference: booking.reference,
      bookingStatus: booking.status,
      tripStatus: trip?.status ?? null,
      // Nothing about the driver before the vendor assigns one.
      driver: row ? { name: row.driver, mobile: row.mobile } : null,
      vehicle: row
        ? {
            registrationNumber: row.registration,
            make: row.make,
            model: row.model,
            color: row.color,
          }
        : null,
      ...this.live(trip, booking),
    };
  }

  // --- Operations and vendors -------------------------------------------------------

  /** Trips under way now, with each car's last position (OBJ-006, VEN-009). */
  async liveTrips(user: AuthUser) {
    const scope = vendorScope(user);
    if (scope !== 'all' && scope.length === 0)
      throw new ForbiddenException('Not available for this account');
    const rows = await this.db
      .select({
        trip: trips,
        booking: bookings,
        driver: drivers.fullName,
        mobile: drivers.mobile,
        registration: vehicles.registrationNumber,
        vendor: vendors.displayName,
      })
      .from(trips)
      .innerJoin(bookings, eq(bookings.id, trips.bookingId))
      .innerJoin(drivers, eq(drivers.id, trips.driverId))
      .innerJoin(vehicles, eq(vehicles.id, trips.vehicleId))
      .innerJoin(vendors, eq(vendors.id, drivers.vendorId))
      .where(
        and(
          inArray(trips.status, [...TRACKED]),
          scope === 'all' ? undefined : inArray(drivers.vendorId, scope),
        ),
      )
      .orderBy(asc(bookings.pickupAt))
      .limit(500);
    const list = rows.map((r) => ({
      reference: r.booking.reference,
      tripStatus: r.trip.status,
      pickupAt: r.booking.pickupAt,
      pickup: (r.booking.pickup as Place).address ?? null,
      drop: (r.booking.drop as Place | null)?.address ?? null,
      driver: { name: r.driver, mobile: r.mobile },
      registrationNumber: r.registration,
      vendor: r.vendor,
      hasOpenException: r.trip.hasOpenException,
      ...this.live(r.trip, r.booking),
    }));
    return {
      total: list.length,
      noSignal: list.filter((t) => t.location === null || t.stale).length,
      trips: list,
    };
  }

  /** One trip's position and full path, also after it ends. */
  async tripPath(user: AuthUser, reference: string) {
    const scope = vendorScope(user);
    const [row] = await this.db
      .select({ trip: trips, booking: bookings, vendorId: drivers.vendorId })
      .from(trips)
      .innerJoin(bookings, eq(bookings.id, trips.bookingId))
      .innerJoin(drivers, eq(drivers.id, trips.driverId))
      .where(eq(bookings.reference, reference));
    if (!row || (scope !== 'all' && !scope.includes(row.vendorId)))
      throw new NotFoundException('Trip not found');
    const points = await this.db
      .select()
      .from(tripLocations)
      .where(eq(tripLocations.tripId, row.trip.id))
      .orderBy(asc(tripLocations.recordedAt))
      .limit(MAX_PATH_POINTS);
    const onTrip = points.filter((p) => p.stage === 'started');
    return {
      reference,
      tripStatus: row.trip.status,
      ...this.live(row.trip, row.booking, true),
      // GPS distance next to what the driver reported, for fare disputes.
      gpsKm: onTrip.length > 1 ? pathKm(onTrip) : null,
      reportedKm: row.trip.actualKm,
      path: points.map((p) => ({
        stage: p.stage,
        latitude: p.latitude,
        longitude: p.longitude,
        accuracy: p.accuracyM,
        speed: p.speedKmh,
        recordedAt: p.recordedAt,
      })),
    };
  }

  /** Deletes GPS points past the retention period. */
  async deleteOld(now = new Date()) {
    const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86_400_000);
    const gone = await this.db
      .delete(tripLocations)
      .where(lt(tripLocations.receivedAt, cutoff))
      .returning({ id: tripLocations.id });
    if (gone.length) this.logger.log(`Deleted ${gone.length} old GPS points`);
    return gone.length;
  }

  // --- Helpers ------------------------------------------------------------------------

  /**
   * The car's last position and ETA. Customers see it only while tracked;
   * `always` (staff, vendors) shows the last fix after the trip too.
   */
  private live(trip: Trip | null, booking: Booking, always = false) {
    const tracked = !!trip && isTracked(trip.status);
    const hasFix =
      !!trip &&
      trip.lastLocationAt !== null &&
      trip.lastLatitude !== null &&
      trip.lastLongitude !== null;
    if (!trip || !hasFix || (!tracked && !always))
      return { tracking: tracked, location: null, stale: false, eta: null };
    const here = {
      latitude: trip.lastLatitude!,
      longitude: trip.lastLongitude!,
    };
    const at = trip.lastLocationAt!;
    const target =
      trip.status === 'en_route'
        ? { to: 'pickup' as const, place: booking.pickup as Place }
        : trip.status === 'started'
          ? { to: 'drop' as const, place: (booking.drop as Place | null) ?? {} }
          : null;
    const eta =
      target &&
      typeof target.place.latitude === 'number' &&
      typeof target.place.longitude === 'number'
        ? {
            to: target.to,
            minutes: etaMinutes(here, {
              latitude: target.place.latitude,
              longitude: target.place.longitude,
            }),
          }
        : null;
    return {
      tracking: tracked,
      location: {
        ...here,
        heading: trip.lastHeading,
        speed: trip.lastSpeedKmh,
        at,
      },
      stale:
        tracked && Date.now() - at.getTime() > STALE_AFTER_MINUTES * 60_000,
      eta,
    };
  }
}
