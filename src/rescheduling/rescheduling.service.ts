import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, count, desc, eq, inArray, sum } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import {
  bookingChanges,
  bookings,
  payments,
  refunds,
  serviceTypes,
  trips,
  users,
  vehicleCategories,
  type Booking,
} from '../database/schema.js';
import { DispatchService } from '../dispatch/dispatch.service.js';
import type { FareBreakdown } from '../pricing/fare-calculator.js';
import { calculateFare, withDiscount } from '../pricing/fare-calculator.js';
import { applyCoupons, type AppliedCoupon } from '../coupons/coupon-rules.js';
import { CouponsService } from '../coupons/coupons.service.js';
import {
  fareView,
  PricingService,
  withDefaults,
} from '../pricing/pricing.service.js';
import { MAX_ADVANCE_DAYS, MAX_TRIP_DAYS } from '../quotes/quotes.service.js';
import { tripDays } from '../quotes/trip-days.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';

type Tx = PgAsyncDatabase<any, any>;
const HOUR = 3_600_000;

/** Before the driver sets off: the time can still change. */
export const RESCHEDULABLE = [
  'pending_payment',
  'payment_confirmed',
  'confirmed',
  'vendor_offered',
  'vendor_accepted',
  'driver_assigned',
] as const;
/** Until the trip starts: passenger details can still change. */
const EDITABLE = [...RESCHEDULABLE, 'driver_reached'] as const;

export interface RescheduleInput {
  pickupAt: string;
  returnAt?: string;
  reason?: string;
}

interface Actor {
  type: 'customer' | 'staff';
  user: AuthUser;
}

interface FareSnapshot {
  pricingRuleId: string;
  fare: FareBreakdown;
  coupons?: AppliedCoupon[];
  corporate?: { accountId: string; discountBp: number };
  [key: string]: unknown;
}

export interface DetailsInput {
  passengerName?: string;
  passengerMobile?: string;
  passengerEmail?: string;
  specialNotes?: string;
  passengers?: number;
  reason?: string;
}

/**
 * Rescheduling (SRS CAN-005, CAN-006) and booking edits (ADM-004).
 *
 * The pickup time moves before a cut-off (customers) or any time before the
 * driver sets off (Operations). The fare is priced again for the new time
 * with the same vehicle and distance. A lower fare is refunded at once; a
 * higher one can be paid now or is collected with the final fare. An
 * assigned driver keeps the trip if free at the new time, and confirms again.
 */
@Injectable()
export class ReschedulingService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly pricing: PricingService,
    private readonly settings: SettingsService,
    private readonly refunds: RefundsService,
    private readonly dispatch: DispatchService,
    private readonly coupons: CouponsService,
  ) {}

  /** What rescheduling to this time would do. Nothing changes. */
  async preview(actor: Actor, reference: string, input: RescheduleInput) {
    const booking = await this.find(this.db, reference, actor);
    const plan = await this.plan(this.db, booking, input, actor);
    return this.planView(booking, plan);
  }

  async reschedule(
    actor: Actor,
    reference: string,
    input: RescheduleInput & { keepFare?: boolean },
  ) {
    const reason =
      input.reason?.trim() ||
      (actor.type === 'customer' ? 'Customer rescheduled' : '');
    if (!reason) throw new BadRequestException('A reason is required');

    const seen = await this.find(this.db, reference, actor);
    const draft = await this.plan(this.db, seen, input, actor);
    const result = await this.db.transaction(async (tx) => {
      const booking = await this.find(tx, reference, actor, true);
      if (
        booking.pickupAt.getTime() !== seen.pickupAt.getTime() ||
        booking.totalPaise !== seen.totalPaise
      ) {
        throw new ConflictException('The booking changed meanwhile; try again');
      }
      const plan = await this.plan(tx, booking, input, actor, draft);
      const fare = input.keepFare && actor.type === 'staff' ? null : plan.fare;
      const snapshot = booking.fareSnapshot as FareSnapshot;
      const newSnapshot: FareSnapshot = fare
        ? {
            ...snapshot,
            pricingRuleId: plan.pricingRuleId,
            fare,
            ...(plan.coupons.length ? { coupons: plan.coupons } : {}),
            repricedAt: new Date().toISOString(),
          }
        : snapshot;
      const totalPaise = fare ? fare.totalPaise : booking.totalPaise;
      const [updated] = await tx
        .update(bookings)
        .set({
          pickupAt: plan.pickupAt,
          returnAt: plan.returnAt,
          fareSnapshot: newSnapshot,
          totalPaise,
          updatedAt: new Date(),
        })
        .where(eq(bookings.id, booking.id))
        .returning();

      if (fare && plan.coupons.length) {
        await this.coupons.updateDiscounts(tx, booking.id, plan.coupons);
      }
      // Paid more than the new fare: the difference goes back now.
      const paid = await this.paidSoFar(tx, booking.id);
      let refundId: string | null = null;
      if (paid > totalPaise) {
        const [payment] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(
            and(
              eq(payments.bookingId, booking.id),
              inArray(payments.status, ['paid', 'partially_refunded']),
            ),
          )
          .orderBy(desc(payments.paidAt))
          .limit(1);
        if (payment) {
          refundId = await this.refunds.createPending(tx, {
            bookingId: booking.id,
            paymentId: payment.id,
            amountPaise: paid - totalPaise,
            reason: `Rescheduled to a lower fare: ${reason}`,
            requestedBy: actor.user.id,
          });
        }
      }

      const driver = await this.dispatch.afterReschedule(tx, updated, {
        type: actor.type,
        user: actor.user,
        reason,
      });
      const previous = {
        pickupAt: booking.pickupAt.toISOString(),
        returnAt: booking.returnAt?.toISOString() ?? null,
      };
      const next = {
        pickupAt: plan.pickupAt.toISOString(),
        returnAt: plan.returnAt?.toISOString() ?? null,
        keptFare: !fare,
        driver,
      };
      await tx.insert(bookingChanges).values({
        bookingId: booking.id,
        kind: 'reschedule',
        previousValue: previous,
        newValue: next,
        fareBeforePaise: booking.totalPaise,
        fareAfterPaise: totalPaise,
        refundId,
        actorUserId: actor.user.id,
        actorType: actor.type,
        reason,
      });
      await recordAudit(tx, {
        action: 'bookings.edit',
        module: 'bookings',
        actor: {
          userId: actor.user.id,
          roles: actor.user.roles.map((r) => r.key),
        },
        entityType: 'booking',
        entityId: booking.id,
        previousValue: { ...previous, totalPaise: booking.totalPaise },
        newValue: { ...next, totalPaise },
        reason,
      });
      // Releasing the driver moves the booking back to vendor_accepted.
      const [{ status }] = await tx
        .select({ status: bookings.status })
        .from(bookings)
        .where(eq(bookings.id, booking.id));
      return {
        booking: { ...updated, status },
        plan,
        refundId,
        driver,
        paid,
      };
    });

    let refund: { amount: number; status: string } | null = null;
    if (result.refundId) {
      const done = await this.refunds.process(result.refundId);
      refund = { amount: toRupees(done.amountPaise), status: done.status };
    }
    const due = Math.max(0, result.booking.totalPaise - result.paid);
    return {
      reference: result.booking.reference,
      status: result.booking.status,
      pickupAt: result.booking.pickupAt,
      returnAt: result.booking.returnAt,
      fare: fareView((result.booking.fareSnapshot as FareSnapshot).fare),
      previousTotal: toRupees(result.plan.currentTotalPaise),
      total: toRupees(result.booking.totalPaise),
      difference: toRupees(
        result.booking.totalPaise - result.plan.currentTotalPaise,
      ),
      refund,
      // Payable now (POST /bookings/{reference}/payments) or with the final fare.
      amountDue:
        result.booking.status === 'pending_payment' ? 0 : toRupees(due),
      driver: result.driver,
      reschedulesLeft: result.plan.reschedulesLeft,
    };
  }

  /** Passenger details and notes (customers); passenger count too (Operations). */
  async editDetails(actor: Actor, reference: string, input: DetailsInput) {
    const reason =
      input.reason?.trim() ||
      (actor.type === 'customer' ? 'Customer updated details' : '');
    if (!reason) throw new BadRequestException('A reason is required');
    if (input.passengers !== undefined && actor.type !== 'staff') {
      throw new BadRequestException(
        'To change the number of passengers, contact support',
      );
    }
    await this.db.transaction(async (tx) => {
      const booking = await this.find(tx, reference, actor, true);
      if (!(EDITABLE as readonly string[]).includes(booking.status)) {
        throw new ConflictException(
          `A booking that is ${booking.status} cannot be changed`,
        );
      }
      const changes: Partial<Booking> = {};
      if (input.passengerName !== undefined) {
        const name = input.passengerName.trim();
        if (!name) throw new BadRequestException('passengerName is required');
        changes.passengerName = name;
      }
      if (input.passengerMobile !== undefined) {
        const mobile = normalizeMobile(input.passengerMobile);
        if (!mobile) {
          throw new BadRequestException(
            'passengerMobile must include the country code, e.g. +919876543210',
          );
        }
        changes.passengerMobile = mobile;
      }
      if (input.passengerEmail !== undefined) {
        changes.passengerEmail = input.passengerEmail
          ? normalizeEmail(input.passengerEmail)
          : null;
      }
      if (input.specialNotes !== undefined) {
        changes.specialNotes = input.specialNotes.trim() || null;
      }
      if (input.passengers !== undefined) {
        const [category] = await tx
          .select({ seats: vehicleCategories.seatingCapacity })
          .from(vehicleCategories)
          .where(eq(vehicleCategories.id, booking.vehicleCategoryId));
        if (input.passengers > category.seats) {
          throw new BadRequestException(
            `This vehicle seats ${category.seats}; choose a bigger vehicle by rebooking`,
          );
        }
        changes.passengers = input.passengers;
      }
      const keys = (Object.keys(changes) as (keyof Booking)[]).filter(
        (k) => changes[k] !== booking[k],
      );
      if (keys.length === 0) throw new BadRequestException('Nothing to change');
      const previous = Object.fromEntries(keys.map((k) => [k, booking[k]]));
      const next = Object.fromEntries(keys.map((k) => [k, changes[k]]));
      await tx
        .update(bookings)
        .set({ ...next, updatedAt: new Date() })
        .where(eq(bookings.id, booking.id));
      await tx.insert(bookingChanges).values({
        bookingId: booking.id,
        kind: 'details',
        previousValue: previous,
        newValue: next,
        actorUserId: actor.user.id,
        actorType: actor.type,
        reason,
      });
      await recordAudit(tx, {
        action: 'bookings.edit',
        module: 'bookings',
        actor: {
          userId: actor.user.id,
          roles: actor.user.roles.map((r) => r.key),
        },
        entityType: 'booking',
        entityId: booking.id,
        previousValue: previous,
        newValue: next,
        reason,
      });
    });
    return this.changes(actor, reference);
  }

  /** The booking's changes, newest first (customers don't see who on staff). */
  async changes(actor: Actor, reference: string) {
    const booking = await this.find(this.db, reference, actor);
    const rows = await this.db
      .select({ change: bookingChanges, by: users.fullName })
      .from(bookingChanges)
      .leftJoin(users, eq(users.id, bookingChanges.actorUserId))
      .where(eq(bookingChanges.bookingId, booking.id))
      .orderBy(desc(bookingChanges.createdAt));
    return {
      reference: booking.reference,
      pickupAt: booking.pickupAt,
      returnAt: booking.returnAt,
      passengerName: booking.passengerName,
      passengerMobile: booking.passengerMobile,
      passengerEmail: booking.passengerEmail,
      specialNotes: booking.specialNotes,
      passengers: booking.passengers,
      total: toRupees(booking.totalPaise),
      changes: rows.map(({ change: c, by }) => ({
        kind: c.kind,
        previous: c.previousValue,
        new: c.newValue,
        fareBefore:
          c.fareBeforePaise === null ? null : toRupees(c.fareBeforePaise),
        fareAfter:
          c.fareAfterPaise === null ? null : toRupees(c.fareAfterPaise),
        reason: c.reason,
        by:
          actor.type === 'staff'
            ? { type: c.actorType, name: by }
            : { type: c.actorType === 'customer' ? 'you' : 'support' },
        at: c.createdAt,
      })),
    };
  }

  // ---------------------------------------------------------------------------

  private async find(db: Tx, reference: string, actor: Actor, lock = false) {
    const query = db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.reference, reference),
          actor.type === 'customer'
            ? eq(bookings.customerUserId, actor.user.id)
            : undefined,
        ),
      );
    const [booking] = lock ? await query.for('update') : await query;
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  /**
   * Checks the new time and prices it. Pricing reads outside any transaction,
   * so inside one the price worked out beforehand is passed in.
   */
  private async plan(
    db: Tx,
    booking: Booking,
    input: RescheduleInput,
    actor: Actor,
    priced?: {
      fare: FareBreakdown;
      pricingRuleId: string;
      coupons: AppliedCoupon[];
    },
  ) {
    const now = new Date();
    if (!(RESCHEDULABLE as readonly string[]).includes(booking.status)) {
      throw new ConflictException(
        `A booking that is ${booking.status} cannot be rescheduled`,
      );
    }
    const [trip] = await db
      .select({ status: trips.status })
      .from(trips)
      .where(eq(trips.bookingId, booking.id));
    if (trip && ['en_route', 'arrived', 'started'].includes(trip.status)) {
      throw new ConflictException(
        'The driver is already on the way; contact support',
      );
    }

    const pickupAt = new Date(input.pickupAt ?? '');
    if (!input.pickupAt || Number.isNaN(pickupAt.getTime())) {
      throw new BadRequestException(
        'pickupAt must be a date and time, e.g. 2026-12-31T07:00:00+05:30',
      );
    }
    const [service] = await db
      .select()
      .from(serviceTypes)
      .where(eq(serviceTypes.id, booking.serviceTypeId));
    const isRoundTrip = service.key === 'round_trip';
    let returnAt: Date | null = null;
    if (isRoundTrip) {
      returnAt = input.returnAt
        ? new Date(input.returnAt)
        : new Date(
            booking.returnAt!.getTime() +
              (pickupAt.getTime() - booking.pickupAt.getTime()),
          );
      if (Number.isNaN(returnAt.getTime())) {
        throw new BadRequestException('returnAt must be a date and time');
      }
      if (returnAt <= pickupAt) {
        throw new BadRequestException('returnAt must be after pickupAt');
      }
    } else if (input.returnAt) {
      throw new BadRequestException('returnAt is only for round trips');
    }
    if (
      pickupAt.getTime() === booking.pickupAt.getTime() &&
      (returnAt?.getTime() ?? null) === (booking.returnAt?.getTime() ?? null)
    ) {
      throw new BadRequestException('That is the booked time already');
    }

    const policy = await this.settings.reschedulePolicy(db);
    let reschedulesLeft: number | null = null;
    if (actor.type === 'customer') {
      const deadline = new Date(
        booking.pickupAt.getTime() - policy.cutoffHours * HOUR,
      );
      if (now > deadline) {
        throw new ConflictException(
          `Rescheduling closes ${policy.cutoffHours} hours before pickup; contact support`,
        );
      }
      if (pickupAt.getTime() < now.getTime() + policy.cutoffHours * HOUR) {
        throw new BadRequestException(
          `The new pickup must be at least ${policy.cutoffHours} hours from now`,
        );
      }
      const [{ n }] = await db
        .select({ n: count() })
        .from(bookingChanges)
        .where(
          and(
            eq(bookingChanges.bookingId, booking.id),
            eq(bookingChanges.kind, 'reschedule'),
            eq(bookingChanges.actorType, 'customer'),
          ),
        );
      if (n >= policy.maxReschedules) {
        throw new ConflictException(
          policy.maxReschedules === 0
            ? 'Bookings cannot be rescheduled online; contact support'
            : `This booking has been rescheduled ${n} times already; contact support`,
        );
      }
      reschedulesLeft = policy.maxReschedules - n - 1;
    }
    const earliest = now.getTime() + service.minLeadMinutes * 60_000;
    if (pickupAt.getTime() < earliest) {
      throw new BadRequestException(
        `Pickup must be at least ${service.minLeadMinutes} minutes from now`,
      );
    }
    if (pickupAt.getTime() > now.getTime() + MAX_ADVANCE_DAYS * 86_400_000) {
      throw new BadRequestException(
        `Pickup can be at most ${MAX_ADVANCE_DAYS} days ahead`,
      );
    }
    const days = returnAt ? tripDays(pickupAt, returnAt) : 1;
    if (days > MAX_TRIP_DAYS) {
      throw new BadRequestException(
        `A round trip can be at most ${MAX_TRIP_DAYS} days`,
      );
    }

    const { fare, pricingRuleId, coupons } =
      priced ?? (await this.price(booking, pickupAt, days));
    return {
      pickupAt,
      returnAt,
      fare,
      pricingRuleId,
      coupons,
      currentTotalPaise: booking.totalPaise,
      paidPaise: await this.paidSoFar(db, booking.id),
      reschedulesLeft,
      deadline:
        actor.type === 'customer'
          ? new Date(booking.pickupAt.getTime() - policy.cutoffHours * HOUR)
          : null,
    };
  }

  /** Same vehicle and distance, priced for the new time (CAN-006). */
  private async price(booking: Booking, pickupAt: Date, days: number) {
    const rule = await this.pricing.findApplicableRule({
      serviceTypeId: booking.serviceTypeId,
      vehicleCategoryId: booking.vehicleCategoryId,
      cityId: booking.pickupCityId,
      destinationCityId: booking.dropCityId,
      at: pickupAt,
      corporateAccountId: booking.corporateAccountId,
    });
    if (!rule) {
      throw new ConflictException(
        'This vehicle cannot be booked for that time',
      );
    }
    const priced = calculateFare(
      withDefaults(rule, await this.settings.pricingDefaults()),
      {
        distanceKm: booking.distanceKm,
        pickupAt,
        days,
        hours: booking.hours ?? undefined,
      },
    );
    // A company booking keeps its contract discount (CORP-002).
    const contract = (booking.fareSnapshot as FareSnapshot).corporate;
    const fare =
      contract && contract.discountBp > 0
        ? withDiscount(
            priced,
            Math.round((priced.subtotalPaise * contract.discountBp) / 10_000),
          )
        : priced;
    // The booking's coupons carry over, worked out on the new fare.
    const booked = (booking.fareSnapshot as FareSnapshot).coupons ?? [];
    if (booked.length === 0) {
      return { fare, pricingRuleId: rule.id, coupons: [] as AppliedCoupon[] };
    }
    const applied = applyCoupons(booked, fare.subtotalPaise);
    return {
      fare: withDiscount(fare, applied.discountPaise),
      pricingRuleId: rule.id,
      coupons: applied.coupons,
    };
  }

  private planView(
    booking: Booking,
    plan: Awaited<ReturnType<ReschedulingService['plan']>>,
  ) {
    const total = plan.fare.totalPaise;
    const paid = plan.paidPaise;
    return {
      reference: booking.reference,
      current: {
        pickupAt: booking.pickupAt,
        returnAt: booking.returnAt,
        total: toRupees(booking.totalPaise),
      },
      proposed: {
        pickupAt: plan.pickupAt,
        returnAt: plan.returnAt,
        fare: fareView(plan.fare),
        total: toRupees(total),
      },
      difference: toRupees(total - booking.totalPaise),
      refund: paid > total ? toRupees(paid - total) : 0,
      // Postpaid company bookings: the new fare goes on the statement.
      amountDue:
        booking.status === 'pending_payment' || booking.postpaid
          ? 0
          : toRupees(Math.max(0, total - paid)),
      rescheduleBy: plan.deadline,
      reschedulesLeft: plan.reschedulesLeft,
    };
  }

  /** Captured payments less refunds processed or still on their way. */
  private async paidSoFar(db: Tx, bookingId: string): Promise<number> {
    const [{ paid }] = await db
      .select({ paid: sum(payments.amountPaise).mapWith(Number) })
      .from(payments)
      .where(
        and(
          eq(payments.bookingId, bookingId),
          inArray(payments.status, ['paid', 'partially_refunded', 'refunded']),
        ),
      );
    const [{ refunded }] = await db
      .select({ refunded: sum(refunds.amountPaise).mapWith(Number) })
      .from(refunds)
      .where(
        and(
          eq(refunds.bookingId, bookingId),
          inArray(refunds.status, ['processed', 'pending', 'failed']),
        ),
      );
    return (paid ?? 0) - (refunded ?? 0);
  }
}
