import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  or,
} from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { BookingsService } from '../bookings/bookings.service.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation } from '../database/pg-errors.js';
import {
  bookingOffers,
  bookings,
  drivers,
  driverAssignments,
  driverVehicles,
  serviceTypes,
  vehicles,
  vendorCities,
  vendors,
  vendorServiceTypes,
  vendorVehicleCategories,
  type Booking,
  type BookingOffer,
  trips,
  tripEvents,
} from '../database/schema.js';
import { fareView } from '../pricing/pricing.service.js';
import { istDate } from '../quotes/trip-days.js';
import { SettingsService } from '../settings/settings.service.js';
import { VendorsService } from '../vendors/vendors.service.js';
import { cancelTrip, upsertTripForAssignment } from '../trips/trip-records.js';
import { tripsOverlap } from './dispatch-rules.js';

type Tx = PgAsyncDatabase<any, any>;

const SWEEP_INTERVAL_MS = 60_000;

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

export interface EligibleVendor {
  vendorId: string;
  code: string;
  displayName: string;
  assignableVehicles: number;
  activeDrivers: number;
  previouslyOffered: boolean;
}

/**
 * Vendor-led dispatch (SRS §17): a confirmed booking is offered to the best
 * eligible vendor with a response deadline; the vendor accepts and assigns its
 * own driver and vehicle; rejection, expiry or release moves on to the next
 * vendor, and Operations can override (BR-013).
 */
@Injectable()
export class DispatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Dispatch');
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly bookingsService: BookingsService,
    private readonly vendorsService: VendorsService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('DISPATCH_SWEEP_ENABLED', 'true') === 'false')
      return;
    this.timer = setInterval(() => {
      this.sweepExpired().catch((e: unknown) =>
        this.logger.error(
          `Offer sweep failed: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    }, SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // --- Eligibility ------------------------------------------------------------------

  /**
   * Vendors that can serve a booking (BKG-005, DISP-001): active, covering the
   * pickup city, service and vehicle category, with at least one assignable
   * vehicle of that category seating the passengers and one active driver.
   * Most assignable vehicles first.
   */
  async eligibleVendors(
    booking: Booking,
    db: Tx = this.db,
  ): Promise<EligibleVendor[]> {
    const today = istDate(new Date());
    const candidates = await db
      .select({
        id: vendors.id,
        code: vendors.code,
        displayName: vendors.displayName,
        approvedAt: vendors.approvedAt,
      })
      .from(vendors)
      .innerJoin(
        vendorCities,
        and(
          eq(vendorCities.vendorId, vendors.id),
          eq(vendorCities.cityId, booking.pickupCityId),
        ),
      )
      .innerJoin(
        vendorServiceTypes,
        and(
          eq(vendorServiceTypes.vendorId, vendors.id),
          eq(vendorServiceTypes.serviceTypeId, booking.serviceTypeId),
        ),
      )
      .innerJoin(
        vendorVehicleCategories,
        and(
          eq(vendorVehicleCategories.vendorId, vendors.id),
          eq(
            vendorVehicleCategories.vehicleCategoryId,
            booking.vehicleCategoryId,
          ),
        ),
      )
      .where(eq(vendors.status, 'active'));
    if (candidates.length === 0) return [];
    const ids = candidates.map((c) => c.id);

    const vehicleCounts = await db
      .select({ vendorId: vehicles.vendorId, total: count() })
      .from(vehicles)
      .where(
        and(
          inArray(vehicles.vendorId, ids),
          eq(vehicles.vehicleCategoryId, booking.vehicleCategoryId),
          eq(vehicles.status, 'active'),
          eq(vehicles.inMaintenance, false),
          gte(vehicles.seatingCapacity, booking.passengers),
          gte(vehicles.insuranceExpiry, today),
          gte(vehicles.permitExpiry, today),
          gte(vehicles.fitnessExpiry, today),
          or(isNull(vehicles.pucExpiry), gte(vehicles.pucExpiry, today)),
        ),
      )
      .groupBy(vehicles.vendorId);
    const driverCounts = await db
      .select({ vendorId: drivers.vendorId, total: count() })
      .from(drivers)
      .where(
        and(
          inArray(drivers.vendorId, ids),
          eq(drivers.status, 'active'),
          gte(drivers.licenseExpiry, today),
        ),
      )
      .groupBy(drivers.vendorId);
    const offered = await db
      .select({ vendorId: bookingOffers.vendorId })
      .from(bookingOffers)
      .where(eq(bookingOffers.bookingId, booking.id));
    const tried = new Set(offered.map((o) => o.vendorId));
    const v = new Map(vehicleCounts.map((r) => [r.vendorId, r.total]));
    const d = new Map(driverCounts.map((r) => [r.vendorId, r.total]));

    return candidates
      .map((c) => ({
        vendorId: c.id,
        code: c.code,
        displayName: c.displayName,
        assignableVehicles: v.get(c.id) ?? 0,
        activeDrivers: d.get(c.id) ?? 0,
        previouslyOffered: tried.has(c.id),
        approvedAt: c.approvedAt,
      }))
      .filter((c) => c.assignableVehicles > 0 && c.activeDrivers > 0)
      .sort(
        (a, b) =>
          b.assignableVehicles - a.assignableVehicles ||
          (a.approvedAt?.getTime() ?? 0) - (b.approvedAt?.getTime() ?? 0),
      )
      .map(({ approvedAt: _a, ...rest }) => rest);
  }

  // --- Offers -----------------------------------------------------------------------

  /**
   * Offers a confirmed booking to the best eligible vendor not tried yet
   * (DISP-002). With none left it stays `confirmed`, in the Operations queue.
   */
  async autoOffer(bookingId: string): Promise<BookingOffer | null> {
    const minutes = await this.settings.vendorResponseMinutes();
    try {
      return await this.db.transaction(async (tx) => {
        const [booking] = await tx
          .select()
          .from(bookings)
          .where(eq(bookings.id, bookingId))
          .for('update');
        if (!booking || booking.status !== 'confirmed') return null;
        const next = (await this.eligibleVendors(booking, tx)).find(
          (v) => !v.previouslyOffered,
        );
        if (!next) {
          this.logger.warn(
            `No eligible vendor left for ${booking.reference}: Operations queue`,
          );
          return null;
        }
        return this.createOffer(
          tx,
          booking,
          next.vendorId,
          minutes,
          null,
          null,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) return null; // another path offered it first
      throw error;
    }
  }

  /** Operations offers a booking to a chosen vendor, withdrawing the current one (DISP-009). */
  async offerTo(
    reference: string,
    vendorId: string,
    user: AuthUser,
    reason?: string,
  ) {
    const text = reason?.trim();
    if (!text)
      throw new BadRequestException('A reason is required for this change');
    const minutes = await this.settings.vendorResponseMinutes();
    await this.db.transaction(async (tx) => {
      const booking = await this.backToConfirmed(tx, reference, {
        type: 'staff',
        user,
        reason: text,
      });
      const [vendor] = await tx
        .select({ status: vendors.status })
        .from(vendors)
        .where(eq(vendors.id, vendorId));
      if (!vendor) throw new NotFoundException('Vendor not found');
      if (vendor.status !== 'active')
        throw new ConflictException(
          'Only an active vendor can receive bookings',
        );
      await this.createOffer(tx, booking, vendorId, minutes, user, text);
    });
    return this.dispatchView(reference);
  }

  async listOffersForVendor(user: AuthUser, status?: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const rows = await this.offerQuery()
      .where(
        and(
          eq(bookingOffers.vendorId, vendorId),
          status
            ? eq(bookingOffers.status, status as BookingOffer['status'])
            : undefined,
        ),
      )
      .orderBy(desc(bookingOffers.offeredAt))
      .limit(100);
    const assigned = await this.bookingsService.assignmentsFor(
      rows.map((r) => r.booking.id),
    );
    return rows.map((r) =>
      this.offerView(
        r.offer,
        r.booking,
        r.serviceType,
        assigned.get(r.booking.id),
      ),
    );
  }

  async getOfferForVendor(user: AuthUser, offerId: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const [row] = await this.offerQuery().where(
      and(eq(bookingOffers.id, offerId), eq(bookingOffers.vendorId, vendorId)),
    );
    if (!row) throw new NotFoundException('Offer not found');
    const assigned = await this.bookingsService.assignmentsFor([
      row.booking.id,
    ]);
    return this.offerView(
      row.offer,
      row.booking,
      row.serviceType,
      assigned.get(row.booking.id),
    );
  }

  /** The vendor takes the booking (DISP-003): within the deadline, while active. */
  async accept(user: AuthUser, offerId: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    await this.db.transaction(async (tx) => {
      const offer = await this.lockOffer(tx, offerId, vendorId);
      if (offer.status !== 'offered')
        throw new ConflictException(`This offer is ${offer.status}`);
      if (offer.respondBy <= new Date())
        throw new ConflictException(
          'The response time for this offer has passed',
        );
      const [vendor] = await tx
        .select({ status: vendors.status })
        .from(vendors)
        .where(eq(vendors.id, vendorId));
      if (vendor.status !== 'active')
        throw new ConflictException('This vendor cannot take bookings now');
      await tx
        .update(bookingOffers)
        .set({
          status: 'accepted',
          respondedAt: new Date(),
          respondedBy: user.id,
        })
        .where(eq(bookingOffers.id, offerId));
      await this.bookingsService.move(tx, offer.bookingId, 'vendor_accepted', {
        type: 'vendor',
        user,
        reason: 'Accepted by vendor',
      });
    });
    return this.getOfferForVendor(user, offerId);
  }

  /** The vendor declines; the booking goes to the next vendor. */
  async reject(user: AuthUser, offerId: string, reason?: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const text = reason?.trim();
    if (!text) throw new BadRequestException('A reason is required to reject');
    const bookingId = await this.db.transaction(async (tx) => {
      const offer = await this.lockOffer(tx, offerId, vendorId);
      if (offer.status !== 'offered')
        throw new ConflictException(`This offer is ${offer.status}`);
      await tx
        .update(bookingOffers)
        .set({
          status: 'rejected',
          respondedAt: new Date(),
          respondedBy: user.id,
          reason: text,
        })
        .where(eq(bookingOffers.id, offerId));
      await this.bookingsService.move(tx, offer.bookingId, 'confirmed', {
        type: 'vendor',
        user,
        reason: `Rejected by vendor: ${text}`,
      });
      return offer.bookingId;
    });
    await this.autoOffer(bookingId);
    return this.getOfferForVendor(user, offerId);
  }

  /** The vendor gives an accepted booking back, e.g. no driver (SRS §38.3). */
  async release(user: AuthUser, offerId: string, reason?: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const text = reason?.trim();
    if (!text)
      throw new BadRequestException(
        'A reason is required to release a booking',
      );
    const bookingId = await this.db.transaction(async (tx) => {
      const offer = await this.lockOffer(tx, offerId, vendorId);
      if (offer.status !== 'accepted')
        throw new ConflictException(`This offer is ${offer.status}`);
      const [booking] = await tx
        .select()
        .from(bookings)
        .where(eq(bookings.id, offer.bookingId));
      if (!['vendor_accepted', 'driver_assigned'].includes(booking.status)) {
        throw new ConflictException('The trip has started; contact Operations');
      }
      await this.backToConfirmed(tx, booking.reference, {
        type: 'vendor',
        user,
        reason: `Released by vendor: ${text}`,
      });
      return offer.bookingId;
    });
    await this.autoOffer(bookingId);
    return this.getOfferForVendor(user, offerId);
  }

  /**
   * Expires offers past their deadline and moves those bookings on (DISP-008).
   * Rows are claimed with SKIP LOCKED, so several app instances don't clash.
   */
  async sweepExpired(): Promise<number> {
    const expired = await this.db.transaction(async (tx) => {
      const due = await tx
        .select()
        .from(bookingOffers)
        .where(
          and(
            eq(bookingOffers.status, 'offered'),
            lte(bookingOffers.respondBy, new Date()),
          ),
        )
        .limit(50)
        .for('update', { skipLocked: true });
      for (const offer of due) {
        await tx
          .update(bookingOffers)
          .set({
            status: 'expired',
            respondedAt: new Date(),
            reason: 'No response in time',
          })
          .where(eq(bookingOffers.id, offer.id));
        await this.bookingsService.move(tx, offer.bookingId, 'confirmed', {
          type: 'system',
          reason: 'Vendor did not respond in time',
        });
      }
      return due.map((o) => o.bookingId);
    });
    for (const bookingId of expired) await this.autoOffer(bookingId);
    return expired.length;
  }

  // --- Assignment -------------------------------------------------------------------

  /** The vendor assigns its driver and vehicle (DISP-005/006). */
  async assign(
    user: AuthUser,
    offerId: string,
    input: { driverId: string; vehicleId: string },
  ) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    await this.db.transaction(async (tx) => {
      const offer = await this.lockOffer(tx, offerId, vendorId);
      if (offer.status !== 'accepted')
        throw new ConflictException('Accept the offer first');
      const booking = await this.lockBooking(tx, offer.bookingId);
      if (booking.status !== 'vendor_accepted') {
        throw new ConflictException(
          booking.status === 'driver_assigned'
            ? 'A driver is already assigned; use reassign'
            : `A booking that is ${booking.status} cannot be assigned`,
        );
      }
      await this.checkAssignable(tx, booking, vendorId, input);
      await this.insertAssignment(tx, booking, vendorId, input, user);
      await this.bookingsService.move(tx, booking.id, 'driver_assigned', {
        type: 'vendor',
        user,
        reason: 'Driver assigned',
      });
    });
    return this.getOfferForVendor(user, offerId);
  }

  /** Replaces the driver or vehicle before the trip starts (VEN-006, BKG-010). */
  async reassign(
    user: AuthUser,
    offerId: string,
    input: { driverId: string; vehicleId: string; reason?: string },
  ) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const text = input.reason?.trim();
    if (!text)
      throw new BadRequestException('A reason is required to reassign');
    await this.db.transaction(async (tx) => {
      const offer = await this.lockOffer(tx, offerId, vendorId);
      if (offer.status !== 'accepted')
        throw new ConflictException(`This offer is ${offer.status}`);
      const booking = await this.lockBooking(tx, offer.bookingId);
      if (booking.status !== 'driver_assigned') {
        throw new ConflictException(
          'Only an assigned booking can be reassigned before the trip starts',
        );
      }
      await this.endAssignment(tx, booking.id, `Reassigned: ${text}`);
      await this.checkAssignable(tx, booking, vendorId, input);
      await this.insertAssignment(tx, booking, vendorId, input, user, text);
    });
    return this.getOfferForVendor(user, offerId);
  }

  /**
   * Operations assigns a driver directly (ADM-006, BR-013), whatever the
   * booking's dispatch state before the trip: the driver's vendor holds it.
   */
  async opsAssign(
    reference: string,
    input: { driverId: string; vehicleId: string; reason?: string },
    user: AuthUser,
  ) {
    const text = input.reason?.trim();
    if (!text)
      throw new BadRequestException(
        'A reason is required for a direct assignment',
      );
    await this.db.transaction(async (tx) => {
      const [driver] = await tx
        .select()
        .from(drivers)
        .where(eq(drivers.id, input.driverId));
      if (!driver) throw new NotFoundException('Driver not found');
      const vendorId = driver.vendorId;
      const [vendor] = await tx
        .select({ status: vendors.status })
        .from(vendors)
        .where(eq(vendors.id, vendorId));
      if (vendor.status !== 'active')
        throw new ConflictException("The driver's vendor is not active");

      let booking = await this.backToConfirmed(tx, reference, {
        type: 'staff',
        user,
        reason: text,
      });
      await this.checkAssignable(tx, booking, vendorId, input);
      await tx.insert(bookingOffers).values({
        bookingId: booking.id,
        vendorId,
        status: 'accepted',
        respondBy: new Date(),
        respondedAt: new Date(),
        offeredBy: user.id,
        respondedBy: user.id,
        reason: `Direct assignment by Operations: ${text}`,
      });
      for (const to of ['vendor_offered', 'vendor_accepted'] as const) {
        booking = await this.bookingsService.move(tx, booking.id, to, {
          type: 'staff',
          user,
          reason: text,
        });
      }
      await this.insertAssignment(tx, booking, vendorId, input, user, text);
      await this.bookingsService.move(tx, booking.id, 'driver_assigned', {
        type: 'staff',
        user,
        reason: text,
      });
      await recordAudit(tx, {
        action: 'bookings.reassign',
        module: 'bookings',
        actor: actorOf(user),
        entityType: 'booking',
        entityId: booking.id,
        newValue: {
          vendorId,
          driverId: input.driverId,
          vehicleId: input.vehicleId,
        },
        reason: text,
      });
    });
    return this.dispatchView(reference);
  }

  // --- Operations views -------------------------------------------------------------

  /** Confirmed bookings no vendor holds: need an offer or manual action (DISP-008). */
  async queue() {
    const rows = await this.db
      .select({ booking: bookings, serviceType: serviceTypes.key })
      .from(bookings)
      .innerJoin(serviceTypes, eq(serviceTypes.id, bookings.serviceTypeId))
      .where(
        and(
          eq(bookings.status, 'confirmed'),
          notExists(
            this.db
              .select({ id: bookingOffers.id })
              .from(bookingOffers)
              .where(
                and(
                  eq(bookingOffers.bookingId, bookings.id),
                  inArray(bookingOffers.status, ['offered', 'accepted']),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(bookings.pickupAt))
      .limit(200);
    return rows.map((r) => ({
      reference: r.booking.reference,
      serviceType: r.serviceType,
      pickupAt: r.booking.pickupAt,
      pickup: r.booking.pickup,
      drop: r.booking.drop,
      passengers: r.booking.passengers,
      vehicleCategoryId: r.booking.vehicleCategoryId,
    }));
  }

  /** Offers and assignments of a booking, with the vendors that could take it. */
  async dispatchView(reference: string) {
    const [booking] = await this.db
      .select()
      .from(bookings)
      .where(eq(bookings.reference, reference));
    if (!booking) throw new NotFoundException('Booking not found');
    const offers = await this.db
      .select({ offer: bookingOffers, vendor: vendors.displayName })
      .from(bookingOffers)
      .innerJoin(vendors, eq(vendors.id, bookingOffers.vendorId))
      .where(eq(bookingOffers.bookingId, booking.id))
      .orderBy(asc(bookingOffers.offeredAt));
    const assignments = await this.db
      .select({
        a: driverAssignments,
        driver: drivers.fullName,
        registration: vehicles.registrationNumber,
      })
      .from(driverAssignments)
      .innerJoin(drivers, eq(drivers.id, driverAssignments.driverId))
      .innerJoin(vehicles, eq(vehicles.id, driverAssignments.vehicleId))
      .where(eq(driverAssignments.bookingId, booking.id))
      .orderBy(asc(driverAssignments.assignedAt));
    return {
      reference: booking.reference,
      status: booking.status,
      eligibleVendors: await this.eligibleVendors(booking),
      offers: offers.map(({ offer, vendor }) => ({
        id: offer.id,
        vendorId: offer.vendorId,
        vendor,
        status: offer.status,
        offeredAt: offer.offeredAt,
        respondBy: offer.respondBy,
        respondedAt: offer.respondedAt,
        offeredBy: offer.offeredBy,
        reason: offer.reason,
      })),
      assignments: assignments.map(({ a, driver, registration }) => ({
        driverId: a.driverId,
        driver,
        vehicleId: a.vehicleId,
        registrationNumber: registration,
        active: a.isActive,
        assignedAt: a.assignedAt,
        endedAt: a.endedAt,
        endReason: a.endReason,
      })),
    };
  }

  /** Runs auto-offer for a confirmed booking on demand (e.g. after an offline payment). */
  async autoOfferByReference(reference: string) {
    const [booking] = await this.db
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.reference, reference));
    if (!booking) throw new NotFoundException('Booking not found');
    await this.autoOffer(booking.id);
    return this.dispatchView(reference);
  }

  // --- Driver app -------------------------------------------------------------------

  /** The signed-in driver's assigned trips (DRV-APP-002/004). */
  async driverTrips(user: AuthUser) {
    const [driver] = await this.db
      .select({ id: drivers.id })
      .from(drivers)
      .where(eq(drivers.userId, user.id));
    if (!driver)
      throw new NotFoundException('You are not registered as a driver');
    const rows = await this.db
      .select({
        booking: bookings,
        serviceType: serviceTypes.key,
        a: driverAssignments,
        registration: vehicles.registrationNumber,
      })
      .from(driverAssignments)
      .innerJoin(bookings, eq(bookings.id, driverAssignments.bookingId))
      .innerJoin(serviceTypes, eq(serviceTypes.id, bookings.serviceTypeId))
      .innerJoin(vehicles, eq(vehicles.id, driverAssignments.vehicleId))
      .where(
        and(
          eq(driverAssignments.driverId, driver.id),
          eq(driverAssignments.isActive, true),
        ),
      )
      .orderBy(asc(bookings.pickupAt));
    return rows.map(({ booking, serviceType, a, registration }) => ({
      reference: booking.reference,
      status: booking.status,
      serviceType,
      pickupAt: booking.pickupAt,
      returnAt: booking.returnAt,
      pickup: booking.pickup,
      drop: booking.drop,
      passengers: booking.passengers,
      // Contact the assigned driver needs for the pickup (BR-017).
      passenger: {
        name: booking.passengerName,
        mobile: booking.passengerMobile,
      },
      specialNotes: booking.specialNotes,
      vehicle: { vehicleId: a.vehicleId, registrationNumber: registration },
      assignedAt: a.assignedAt,
    }));
  }

  // --- Helpers ----------------------------------------------------------------------

  private async createOffer(
    tx: Tx,
    booking: Booking,
    vendorId: string,
    minutes: number,
    user: AuthUser | null,
    reason: string | null,
  ) {
    const [offer] = await tx
      .insert(bookingOffers)
      .values({
        bookingId: booking.id,
        vendorId,
        respondBy: new Date(Date.now() + minutes * 60_000),
        offeredBy: user?.id ?? null,
        reason,
      })
      .returning();
    await this.bookingsService.move(tx, booking.id, 'vendor_offered', {
      type: user ? 'staff' : 'system',
      user: user ?? undefined,
      reason: user ? `Offered by Operations: ${reason}` : 'Offered to vendor',
    });
    return offer;
  }

  /**
   * Withdraws the open offer, ends the assignment and walks the booking back
   * to `confirmed` (from vendor_offered, vendor_accepted or driver_assigned).
   */
  private async backToConfirmed(
    tx: Tx,
    reference: string,
    actor: { type: 'staff' | 'vendor'; user: AuthUser; reason: string },
  ): Promise<Booking> {
    const [found] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.reference, reference))
      .for('update');
    if (!found) throw new NotFoundException('Booking not found');
    if (
      ![
        'confirmed',
        'vendor_offered',
        'vendor_accepted',
        'driver_assigned',
      ].includes(found.status)
    ) {
      throw new ConflictException(
        `A booking that is ${found.status} cannot be dispatched`,
      );
    }
    await tx
      .update(bookingOffers)
      .set({
        status: 'withdrawn',
        respondedAt: new Date(),
        reason: actor.reason,
      })
      .where(
        and(
          eq(bookingOffers.bookingId, found.id),
          inArray(bookingOffers.status, ['offered', 'accepted']),
        ),
      );
    await this.endAssignment(tx, found.id, actor.reason);
    let booking = found;
    if (booking.status === 'driver_assigned') {
      booking = await this.bookingsService.move(
        tx,
        booking.id,
        'vendor_accepted',
        actor,
      );
    }
    if (booking.status !== 'confirmed') {
      booking = await this.bookingsService.move(
        tx,
        booking.id,
        'confirmed',
        actor,
      );
    }
    return booking;
  }

  /**
   * BR-002/003/005/007: the vendor's own active, compliant driver and vehicle,
   * mapped to each other, of the booked category with enough seats, and free
   * for the trip's time.
   */
  private async checkAssignable(
    tx: Tx,
    booking: Booking,
    vendorId: string,
    input: { driverId: string; vehicleId: string },
  ) {
    const today = istDate(new Date());
    const [driver] = await tx
      .select()
      .from(drivers)
      .where(
        and(eq(drivers.id, input.driverId), eq(drivers.vendorId, vendorId)),
      );
    if (!driver)
      throw new BadRequestException("That driver isn't in this vendor's pool");
    const [vehicle] = await tx
      .select()
      .from(vehicles)
      .where(
        and(eq(vehicles.id, input.vehicleId), eq(vehicles.vendorId, vendorId)),
      );
    if (!vehicle)
      throw new BadRequestException(
        "That vehicle isn't in this vendor's fleet",
      );

    const problems: string[] = [];
    if (driver.status !== 'active')
      problems.push(`the driver is ${driver.status}`);
    if (driver.licenseExpiry < today)
      problems.push("the driver's licence has expired");
    if (vehicle.status !== 'active')
      problems.push(`the vehicle is ${vehicle.status}`);
    if (vehicle.inMaintenance) problems.push('the vehicle is in maintenance');
    const expired = (
      [
        ['insurance', vehicle.insuranceExpiry],
        ['permit', vehicle.permitExpiry],
        ['fitness', vehicle.fitnessExpiry],
        ['PUC', vehicle.pucExpiry],
      ] as const
    ).filter(([, d]) => d && d < today);
    for (const [name] of expired)
      problems.push(`the vehicle's ${name} has expired`);
    if (vehicle.vehicleCategoryId !== booking.vehicleCategoryId) {
      problems.push('the vehicle is not of the booked category');
    }
    if (vehicle.seatingCapacity < booking.passengers)
      problems.push('the vehicle has too few seats');
    const [mapped] = await tx
      .select({ id: driverVehicles.id })
      .from(driverVehicles)
      .where(
        and(
          eq(driverVehicles.driverId, driver.id),
          eq(driverVehicles.vehicleId, vehicle.id),
          isNull(driverVehicles.endedAt),
        ),
      );
    if (!mapped) problems.push('the driver is not mapped to this vehicle');
    if (problems.length > 0) {
      throw new ConflictException(`Cannot assign: ${problems.join('; ')}`);
    }

    const busy = await tx
      .select({ booking: bookings, driverId: driverAssignments.driverId })
      .from(driverAssignments)
      .innerJoin(bookings, eq(bookings.id, driverAssignments.bookingId))
      .where(
        and(
          eq(driverAssignments.isActive, true),
          ne(driverAssignments.bookingId, booking.id),
          or(
            eq(driverAssignments.driverId, driver.id),
            eq(driverAssignments.vehicleId, vehicle.id),
          ),
        ),
      );
    const clash = busy.find((b) => tripsOverlap(b.booking, booking));
    if (clash) {
      throw new ConflictException(
        `Cannot assign: ${clash.driverId === driver.id ? 'the driver' : 'the vehicle'} is on ${clash.booking.reference} at that time`,
      );
    }
  }

  private async insertAssignment(
    tx: Tx,
    booking: Booking,
    vendorId: string,
    input: { driverId: string; vehicleId: string },
    user: AuthUser,
    reason?: string,
  ) {
    await tx.insert(driverAssignments).values({
      bookingId: booking.id,
      vendorId,
      driverId: input.driverId,
      vehicleId: input.vehicleId,
      assignedBy: user.id,
    });
    await upsertTripForAssignment(tx, {
      bookingId: booking.id,
      driverId: input.driverId,
      vehicleId: input.vehicleId,
      actorUserId: user.id,
    });
    await recordAudit(tx, {
      action: reason ? 'dispatch.reassign' : 'dispatch.assign',
      module: 'dispatch',
      actor: actorOf(user),
      entityType: 'booking',
      entityId: booking.id,
      newValue: {
        vendorId,
        driverId: input.driverId,
        vehicleId: input.vehicleId,
      },
      reason,
    });
  }

  /**
   * After a booking's time changes (inside the caller's transaction, booking
   * row already updated). An open offer stays with the vendor. An assigned
   * driver keeps the trip if they and the vehicle are free at the new time and
   * must confirm it again; otherwise the assignment ends and the vendor
   * assigns someone else (back to vendor_accepted).
   */
  async afterReschedule(
    tx: Tx,
    booking: Booking,
    actor: { type: 'customer' | 'staff'; user: AuthUser; reason: string },
  ): Promise<'none' | 'driver_kept' | 'driver_released'> {
    const [active] = await tx
      .select()
      .from(driverAssignments)
      .where(
        and(
          eq(driverAssignments.bookingId, booking.id),
          eq(driverAssignments.isActive, true),
        ),
      );
    if (!active) return 'none';
    const busy = await tx
      .select({ booking: bookings, driverId: driverAssignments.driverId })
      .from(driverAssignments)
      .innerJoin(bookings, eq(bookings.id, driverAssignments.bookingId))
      .where(
        and(
          eq(driverAssignments.isActive, true),
          ne(driverAssignments.bookingId, booking.id),
          or(
            eq(driverAssignments.driverId, active.driverId),
            eq(driverAssignments.vehicleId, active.vehicleId),
          ),
        ),
      );
    const clash = busy.find((b) => tripsOverlap(b.booking, booking));
    if (clash) {
      const who = clash.driverId === active.driverId ? 'driver' : 'vehicle';
      await this.endAssignment(
        tx,
        booking.id,
        `Rescheduled: the ${who} is on ${clash.booking.reference} at the new time`,
      );
      if (booking.status === 'driver_assigned') {
        await this.bookingsService.move(tx, booking.id, 'vendor_accepted', {
          ...actor,
          reason: `Rescheduled; the ${who} is not free at the new time`,
        });
      }
      return 'driver_released';
    }
    const [trip] = await tx
      .update(trips)
      .set({ status: 'assigned', confirmedAt: null })
      .where(
        and(
          eq(trips.bookingId, booking.id),
          inArray(trips.status, ['assigned', 'confirmed']),
        ),
      )
      .returning({ id: trips.id });
    if (trip) {
      await tx.insert(tripEvents).values({
        tripId: trip.id,
        type: 'rescheduled',
        note: `New pickup ${booking.pickupAt.toISOString()}: ${actor.reason}`,
        actorUserId: actor.user.id,
        actorType: actor.type,
      });
    }
    return 'driver_kept';
  }

  private async endAssignment(tx: Tx, bookingId: string, reason: string) {
    await tx
      .update(driverAssignments)
      .set({ isActive: false, endedAt: new Date(), endReason: reason })
      .where(
        and(
          eq(driverAssignments.bookingId, bookingId),
          eq(driverAssignments.isActive, true),
        ),
      );
    await cancelTrip(tx, bookingId, reason);
  }

  private async lockOffer(tx: Tx, offerId: string, vendorId: string) {
    const [offer] = await tx
      .select()
      .from(bookingOffers)
      .where(
        and(
          eq(bookingOffers.id, offerId),
          eq(bookingOffers.vendorId, vendorId),
        ),
      )
      .for('update');
    if (!offer) throw new NotFoundException('Offer not found');
    return offer;
  }

  private async lockBooking(tx: Tx, id: string) {
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, id))
      .for('update');
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  private offerQuery() {
    return this.db
      .select({
        offer: bookingOffers,
        booking: bookings,
        serviceType: serviceTypes.key,
      })
      .from(bookingOffers)
      .innerJoin(bookings, eq(bookings.id, bookingOffers.bookingId))
      .innerJoin(serviceTypes, eq(serviceTypes.id, bookings.serviceTypeId))
      .$dynamic();
  }

  /**
   * What a vendor sees of an offered booking (Vendor UI §7-8). The passenger's
   * mobile only once the vendor has accepted (BR-017).
   */
  private offerView(
    offer: BookingOffer,
    booking: Booking,
    serviceType: string,
    assignment?: Awaited<
      ReturnType<BookingsService['assignmentsFor']>
    > extends Map<string, infer V>
      ? V
      : never,
  ) {
    const accepted = offer.status === 'accepted';
    const snapshot = booking.fareSnapshot as {
      fare: Parameters<typeof fareView>[0];
      vehicleCategory: unknown;
    };
    return {
      offerId: offer.id,
      offerStatus: offer.status,
      offeredAt: offer.offeredAt,
      respondBy: offer.respondBy,
      respondedAt: offer.respondedAt,
      reason: offer.reason,
      booking: {
        reference: booking.reference,
        status: accepted ? booking.status : undefined,
        serviceType,
        vehicleCategory: snapshot.vehicleCategory,
        pickup: booking.pickup,
        drop: booking.drop,
        pickupAt: booking.pickupAt,
        returnAt: booking.returnAt,
        hours: booking.hours,
        passengers: booking.passengers,
        distanceKm: booking.distanceKm,
        fareTotal: fareView(snapshot.fare).total,
        passenger: {
          name: booking.passengerName,
          mobile: accepted ? booking.passengerMobile : undefined,
        },
        specialNotes: booking.specialNotes,
      },
      assignment: accepted ? (assignment ?? null) : null,
    };
  }
}
