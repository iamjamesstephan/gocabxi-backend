import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gte, inArray, lt, notInArray } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import { cancellationCharge } from '../cancellation/cancellation-charge.js';
import { CancellationPoliciesService } from '../cancellation/cancellation-policies.service.js';
import { toRupees } from '../common/money.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation } from '../database/pg-errors.js';
import {
  bookings,
  bookingOffers,
  bookingStatusHistory,
  drivers,
  driverAssignments,
  payments,
  quotes,
  serviceTypes,
  trips,
  vehicles,
  type Booking,
} from '../database/schema.js';
import { fareView } from '../pricing/pricing.service.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { cancelTrip, tripSummary } from '../trips/trip-records.js';
import type { QuoteOption } from '../quotes/quotes.service.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';
import { CouponsService } from '../coupons/coupons.service.js';
import type { AppliedCoupon } from '../coupons/coupon-rules.js';
import {
  withDiscount,
  type FareBreakdown,
} from '../pricing/fare-calculator.js';
import {
  canTransition,
  COMPLETED_STATUSES,
  isBackward,
  newBookingReference,
  type BookingStatus,
} from './booking-status.js';
import type { CreateBookingDto } from './bookings.dto.js';

type Tx = PgAsyncDatabase<any, any>;
type ActorType = 'customer' | 'staff' | 'vendor' | 'driver' | 'system';
export type BookingFilter = 'upcoming' | 'completed' | 'cancelled';
/** Staff cancellations: no charge (platform's side), the policy, or a no-show. */
export type CancellationChargeMode = 'none' | 'policy' | 'no_show';

/** What a booking stores about its fare (paise), from the quote option. */
interface FareSnapshot {
  pricingRuleId: string;
  vehicleCategory: QuoteOption['vehicleCategory'];
  fare: QuoteOption['fare'];
  quotedAt: string;
  /** Coupons applied, with their terms, so re-pricing keeps the discount. */
  coupons?: AppliedCoupon[];
  /** A company booking's contract terms, so re-pricing keeps them. */
  corporate?: { accountId: string; discountBp: number };
}

/**
 * A booking billed to a company (SRS §26), worked out by CorporateService:
 * the contract fare is priced before the transaction; `check` runs inside it
 * (locks the account, checks credit).
 */
export interface CorporateBooking {
  accountId: string;
  costCenter: string | null;
  postpaid: boolean;
  needsApproval: boolean;
  /** The Operations user booking for the employee, if any. */
  bookedBy?: AuthUser;
  fare: FareBreakdown;
  pricingRuleId: string;
  discountBp: number;
  check: (tx: Tx, totalPaise: number) => Promise<void>;
}

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

@Injectable()
export class BookingsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly policies: CancellationPoliciesService,
    private readonly refunds: RefundsService,
    private readonly coupons: CouponsService,
  ) {}

  /**
   * Books a quote option for the signed-in user. The fare is copied from the
   * quote (never recalculated). A quote is booked once; repeating the request
   * with the same `idempotencyKey` returns the first booking.
   */
  async create(
    user: AuthUser,
    body: CreateBookingDto,
    idempotencyKey?: string,
    corporate?: CorporateBooking,
  ): Promise<{
    booking: ReturnType<BookingsService['view']>;
    created: boolean;
  }> {
    if (idempotencyKey) {
      const existing = await this.findByIdempotencyKey(user.id, idempotencyKey);
      if (existing) return { booking: existing, created: false };
    }

    const [quote] = await this.db
      .select()
      .from(quotes)
      .where(eq(quotes.id, body.quoteId));
    if (!quote) throw new NotFoundException('Quote not found');
    const now = new Date();
    if (quote.expiresAt <= now) {
      throw new BadRequestException('This quote has expired. Get a new quote.');
    }
    if (quote.pickupAt <= now) {
      throw new BadRequestException(
        'The pickup time has passed. Get a new quote.',
      );
    }
    const option = (quote.options as QuoteOption[]).find(
      (o) => o.vehicleCategory.id === body.vehicleCategoryId,
    );
    if (!option) {
      throw new BadRequestException('That vehicle is not in this quote');
    }

    const passengerName = (body.passengerName ?? user.fullName).trim();
    if (!passengerName)
      throw new BadRequestException('passengerName is required');
    const passengerMobile = body.passengerMobile
      ? normalizeMobile(body.passengerMobile)
      : user.mobile;
    if (!passengerMobile) {
      throw new BadRequestException(
        'passengerMobile must include the country code, e.g. +919876543210',
      );
    }

    if (corporate && body.couponCodes?.length) {
      throw new BadRequestException(
        'Coupons cannot be used on company bookings',
      );
    }
    const firstStatus: BookingStatus = !corporate
      ? 'pending_payment'
      : corporate.needsApproval
        ? 'pending_approval'
        : corporate.postpaid
          ? 'confirmed'
          : 'pending_payment';
    const actor = corporate?.bookedBy ?? user;

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const id = await this.db.transaction(async (tx) => {
          // Coupons are checked here, with their rows locked (MKT-004/005).
          const applied = await this.coupons.resolve(
            tx,
            user,
            {
              serviceTypeId: quote.serviceTypeId,
              vehicleCategoryId: option.vehicleCategory.id,
              pickupCityId: quote.pickupCityId,
              dropCityId: quote.dropCityId,
              subtotalPaise: option.fare.subtotalPaise,
            },
            body.couponCodes ?? [],
            true,
          );
          const fare = corporate
            ? corporate.fare
            : applied.length
              ? withDiscount(
                  option.fare,
                  applied.reduce((sum, c) => sum + c.discountPaise, 0),
                )
              : option.fare;
          if (corporate) await corporate.check(tx, fare.totalPaise);
          const snapshot: FareSnapshot = {
            pricingRuleId: corporate?.pricingRuleId ?? option.pricingRuleId,
            vehicleCategory: option.vehicleCategory,
            fare,
            quotedAt: quote.createdAt.toISOString(),
            ...(applied.length ? { coupons: applied } : {}),
            ...(corporate
              ? {
                  corporate: {
                    accountId: corporate.accountId,
                    discountBp: corporate.discountBp,
                  },
                }
              : {}),
          };
          const [booking] = await tx
            .insert(bookings)
            .values({
              reference: newBookingReference(),
              customerUserId: user.id,
              quoteId: quote.id,
              serviceTypeId: quote.serviceTypeId,
              vehicleCategoryId: option.vehicleCategory.id,
              pickupCityId: quote.pickupCityId,
              dropCityId: quote.dropCityId,
              pickup: quote.pickup,
              drop: quote.drop,
              pickupAt: quote.pickupAt,
              returnAt: quote.returnAt,
              hours: quote.hours,
              passengers: quote.passengers,
              distanceKm: quote.distanceKm,
              passengerName,
              passengerMobile,
              passengerEmail: body.passengerEmail
                ? normalizeEmail(body.passengerEmail)
                : user.email,
              specialNotes: body.specialNotes?.trim() || null,
              fareSnapshot: snapshot,
              totalPaise: fare.totalPaise,
              idempotencyKey: idempotencyKey ?? null,
              status: firstStatus,
              corporateAccountId: corporate?.accountId ?? null,
              postpaid: corporate?.postpaid ?? false,
              costCenter: corporate?.costCenter ?? null,
              bookedByUserId: corporate?.bookedBy?.id ?? null,
            })
            .returning({ id: bookings.id, reference: bookings.reference });
          await tx.insert(bookingStatusHistory).values({
            bookingId: booking.id,
            toStatus: firstStatus,
            actorUserId: actor.id,
            actorType: corporate?.bookedBy ? 'staff' : 'customer',
            ...(firstStatus === 'confirmed'
              ? { reason: 'Billed to the company account' }
              : firstStatus === 'pending_approval'
                ? { reason: 'Waiting for company approval' }
                : {}),
          });
          await tx
            .update(quotes)
            .set({ customerUserId: user.id })
            .where(eq(quotes.id, quote.id));
          await recordAudit(tx, {
            action: 'bookings.create',
            module: 'bookings',
            actor: actorOf(actor),
            entityType: 'booking',
            entityId: booking.id,
            newValue: {
              reference: booking.reference,
              quoteId: quote.id,
              vehicleCategoryId: option.vehicleCategory.id,
              totalPaise: fare.totalPaise,
              coupons: applied.map((c) => ({
                code: c.code,
                discountPaise: c.discountPaise,
              })),
              ...(corporate
                ? {
                    corporateAccountId: corporate.accountId,
                    postpaid: corporate.postpaid,
                    costCenter: corporate.costCenter,
                    status: firstStatus,
                  }
                : {}),
            },
          });
          await this.coupons.redeem(tx, booking.id, user.id, applied);
          return booking.id;
        });
        return { booking: await this.getById(id), created: true };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const constraint = constraintOf(error);
        if (constraint === 'bookings_reference_key') continue; // new reference
        if (idempotencyKey) {
          const existing = await this.findByIdempotencyKey(
            user.id,
            idempotencyKey,
          );
          if (existing) return { booking: existing, created: false };
        }
        throw new ConflictException('This quote has already been booked');
      }
    }
    throw new ConflictException('Could not create the booking; try again');
  }

  /** The user's bookings, soonest pickup first for upcoming, latest first otherwise. */
  async listForCustomer(userId: string, filter?: BookingFilter) {
    const terminal: BookingStatus[] = [...COMPLETED_STATUSES, 'cancelled'];
    const rows = await this.query()
      .where(
        and(
          eq(bookings.customerUserId, userId),
          filter === 'upcoming'
            ? notInArray(bookings.status, terminal)
            : undefined,
          filter === 'completed'
            ? inArray(bookings.status, [...COMPLETED_STATUSES])
            : undefined,
          filter === 'cancelled' ? eq(bookings.status, 'cancelled') : undefined,
        ),
      )
      .orderBy(
        filter === 'upcoming'
          ? asc(bookings.pickupAt)
          : desc(bookings.pickupAt),
      )
      .limit(100);
    const ids = rows.map((r) => r.booking.id);
    const assigned = await this.assignmentsFor(ids);
    const tripsBy = await this.tripsFor(ids);
    return rows.map((r) => ({
      ...this.view(r.booking, r.serviceType),
      assignment: assigned.get(r.booking.id) ?? null,
      trip: tripsBy.get(r.booking.id) ?? null,
    }));
  }

  /** A customer's own booking; someone else's is simply not found. */
  async getForCustomer(userId: string, reference: string) {
    const [row] = await this.query().where(
      and(
        eq(bookings.reference, reference),
        eq(bookings.customerUserId, userId),
      ),
    );
    if (!row) throw new NotFoundException('Booking not found');
    const assigned = await this.assignmentsFor([row.booking.id]);
    const tripsBy = await this.tripsFor([row.booking.id]);
    return {
      ...this.view(row.booking, row.serviceType),
      assignment: assigned.get(row.booking.id) ?? null,
      trip: tripsBy.get(row.booking.id) ?? null,
    };
  }

  /**
   * What cancelling now would cost and refund (CUS-WEB-011: shown before the
   * customer confirms). Nothing changes.
   */
  async cancellationQuote(userId: string, reference: string) {
    const [booking] = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.reference, reference),
          eq(bookings.customerUserId, userId),
        ),
      );
    if (!booking) throw new NotFoundException('Booking not found');
    const cancellable = canTransition(booking.status, 'cancelled');
    const terms = cancellable
      ? await this.cancellationTerms(this.db, booking, 'policy', new Date())
      : null;
    return {
      reference: booking.reference,
      status: booking.status,
      cancellable,
      paid: toRupees(terms?.paidPaise ?? 0),
      charge: toRupees(terms?.chargePaise ?? 0),
      refund: toRupees(terms?.refundPaise ?? 0),
      chargePercent: terms?.chargePercent ?? 0,
      noShow: terms?.noShow ?? false,
      hoursBeforePickup: terms
        ? Math.round(terms.hoursBeforePickup * 10) / 10
        : null,
      policyId: terms?.policyId ?? null,
    };
  }

  /**
   * Customer cancellation before the trip starts. A paid booking keeps the
   * charge of the policy in effect now (BR-011) and the rest is refunded.
   */
  async cancelForCustomer(user: AuthUser, reference: string, reason?: string) {
    const refundId = await this.db.transaction(async (tx) => {
      const booking = await this.lock(tx, reference, user.id);
      return this.cancel(tx, booking, 'policy', {
        type: 'customer',
        user,
        reason: reason?.trim() || 'Cancelled by customer',
      });
    });
    if (refundId) await this.refunds.process(refundId);
    return this.getForCustomer(user.id, reference);
  }

  /** Staff search (ADM-002): by reference, passenger mobile, status, pickup dates. */
  async search(filter: {
    reference?: string;
    mobile?: string;
    status?: string;
    from?: string;
    to?: string;
  }) {
    const mobile = filter.mobile ? normalizeMobile(filter.mobile) : undefined;
    const rows = await this.query()
      .where(
        and(
          filter.reference
            ? eq(bookings.reference, filter.reference.trim().toUpperCase())
            : undefined,
          mobile ? eq(bookings.passengerMobile, mobile) : undefined,
          filter.status
            ? eq(bookings.status, filter.status as BookingStatus)
            : undefined,
          filter.from
            ? gte(bookings.pickupAt, new Date(filter.from))
            : undefined,
          filter.to ? lt(bookings.pickupAt, new Date(filter.to)) : undefined,
        ),
      )
      .orderBy(desc(bookings.pickupAt))
      .limit(100);
    return rows.map((r) => ({
      ...this.view(r.booking, r.serviceType),
      customerUserId: r.booking.customerUserId,
    }));
  }

  /** A booking with its full status history, for staff. */
  async getForStaff(reference: string) {
    const [row] = await this.query().where(eq(bookings.reference, reference));
    if (!row) throw new NotFoundException('Booking not found');
    const history = await this.db
      .select()
      .from(bookingStatusHistory)
      .where(eq(bookingStatusHistory.bookingId, row.booking.id))
      .orderBy(asc(bookingStatusHistory.createdAt));
    const assigned = await this.assignmentsFor([row.booking.id]);
    return {
      ...this.view(row.booking, row.serviceType),
      customerUserId: row.booking.customerUserId,
      assignment: assigned.get(row.booking.id) ?? null,
      history: history.map((h) => ({
        from: h.fromStatus,
        to: h.toStatus,
        actorType: h.actorType,
        actorUserId: h.actorUserId,
        reason: h.reason,
        at: h.createdAt,
      })),
    };
  }

  /** Staff status change along the allowed lifecycle; audited. */
  async changeStatus(
    user: AuthUser,
    reference: string,
    to: BookingStatus,
    reason?: string,
    chargeMode: CancellationChargeMode = 'none',
  ) {
    const refundId = await this.db.transaction(async (tx) => {
      const booking = await this.lock(tx, reference);
      const dispatchStates: BookingStatus[] = [
        'vendor_offered',
        'vendor_accepted',
        'driver_assigned',
      ];
      if (
        dispatchStates.includes(to) ||
        (dispatchStates.includes(booking.status) && to === 'confirmed')
      ) {
        throw new ConflictException(
          'Use the dispatch endpoints to offer, assign or take back a booking',
        );
      }
      if (to === 'cancelled') {
        return this.cancel(tx, booking, chargeMode, {
          type: 'staff',
          user,
          reason,
        });
      }
      await this.transition(tx, booking, to, { type: 'staff', user, reason });
      return null;
    });
    if (refundId) await this.refunds.process(refundId);
    return this.getForStaff(reference);
  }

  /** A company approver or Operations decline a booking waiting for approval. */
  async decline(
    reference: string,
    actor: { type: ActorType; user: AuthUser; reason: string },
  ) {
    const refundId = await this.db.transaction(async (tx) => {
      const booking = await this.lock(tx, reference);
      if (booking.status !== 'pending_approval')
        throw new ConflictException('This booking is not waiting for approval');
      return this.cancel(tx, booking, 'none', actor);
    });
    if (refundId) await this.refunds.process(refundId);
  }

  /**
   * After a successful payment, inside the payment's transaction: a booking
   * awaiting payment becomes `payment_confirmed`, then `confirmed` (system).
   * Returns the booking's status before, so the caller can flag a payment for
   * a booking that was already paid or cancelled.
   */
  async confirmPaid(tx: Tx, bookingId: string): Promise<BookingStatus> {
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .for('update');
    if (!booking) throw new NotFoundException('Booking not found');
    const before = booking.status;
    if (before !== 'pending_payment') return before;
    await this.transition(tx, booking, 'payment_confirmed', {
      type: 'system',
      reason: 'Payment received',
    });
    await this.transition(
      tx,
      { ...booking, status: 'payment_confirmed' },
      'confirmed',
      { type: 'system', reason: 'Booking confirmed after payment' },
    );
    return before;
  }

  /**
   * For dispatch: moves a booking along its lifecycle inside the caller's
   * transaction (locks the row; checks the transition).
   */
  async move(
    tx: Tx,
    bookingId: string,
    to: BookingStatus,
    actor: { type: ActorType; user?: AuthUser; reason?: string },
  ): Promise<Booking> {
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .for('update');
    if (!booking) throw new NotFoundException('Booking not found');
    await this.transition(tx, booking, to, actor);
    return { ...booking, status: to };
  }

  /** Trip status (and start code until started) of each booking, for its customer. */
  private async tripsFor(bookingIds: string[]) {
    const out = new Map<string, ReturnType<typeof tripSummary>>();
    if (bookingIds.length === 0) return out;
    const rows = await this.db
      .select()
      .from(trips)
      .where(inArray(trips.bookingId, bookingIds));
    for (const t of rows) {
      if (t.status !== 'cancelled') out.set(t.bookingId, tripSummary(t));
    }
    return out;
  }

  /** The active driver and vehicle of each booking (DISP-007). */
  async assignmentsFor(bookingIds: string[]) {
    const out = new Map<
      string,
      {
        driver: { name: string; mobile: string };
        vehicle: {
          registrationNumber: string;
          make: string;
          model: string;
          color: string | null;
        };
        assignedAt: Date;
      }
    >();
    if (bookingIds.length === 0) return out;
    const rows = await this.db
      .select({
        bookingId: driverAssignments.bookingId,
        assignedAt: driverAssignments.assignedAt,
        name: drivers.fullName,
        mobile: drivers.mobile,
        registrationNumber: vehicles.registrationNumber,
        make: vehicles.make,
        model: vehicles.model,
        color: vehicles.color,
      })
      .from(driverAssignments)
      .innerJoin(drivers, eq(drivers.id, driverAssignments.driverId))
      .innerJoin(vehicles, eq(vehicles.id, driverAssignments.vehicleId))
      .where(
        and(
          inArray(driverAssignments.bookingId, bookingIds),
          eq(driverAssignments.isActive, true),
        ),
      );
    for (const r of rows) {
      out.set(r.bookingId, {
        driver: { name: r.name, mobile: r.mobile },
        vehicle: {
          registrationNumber: r.registrationNumber,
          make: r.make,
          model: r.model,
          color: r.color,
        },
        assignedAt: r.assignedAt,
      });
    }
    return out;
  }

  // --- Helpers ---------------------------------------------------------------

  /**
   * The charge and refund for cancelling a locked booking at `at`. Only a paid
   * booking is charged; unpaid ones cost nothing.
   */
  private async cancellationTerms(
    tx: Tx,
    booking: Booking,
    mode: CancellationChargeMode,
    at: Date,
  ) {
    const [paid] = await tx
      .select()
      .from(payments)
      .where(
        and(eq(payments.bookingId, booking.id), eq(payments.status, 'paid')),
      )
      .orderBy(desc(payments.paidAt))
      .limit(1);
    const paidPaise = paid?.amountPaise ?? 0;
    // Postpaid company bookings: the charge is on the fare, billed on the statement.
    const policy =
      (paid || booking.postpaid) && mode !== 'none'
        ? await this.policies.findApplicable(booking.serviceTypeId, at, tx)
        : null;
    const charge = policy
      ? cancellationCharge(policy, {
          totalPaise: booking.postpaid ? booking.totalPaise : paidPaise,
          pickupAt: booking.pickupAt,
          cancelledAt: at,
          noShow: mode === 'no_show',
        })
      : null;
    const chargePaise = charge?.chargePaise ?? 0;
    return {
      payment: paid ?? null,
      paidPaise,
      chargePaise,
      refundPaise: booking.postpaid ? 0 : paidPaise - chargePaise,
      chargePercent: charge?.chargePercent ?? 0,
      noShow: charge?.noShow ?? false,
      hoursBeforePickup:
        (booking.pickupAt.getTime() - at.getTime()) / 3_600_000,
      policyId: policy?.id ?? null,
    };
  }

  /**
   * Cancels a locked booking, records the charge and creates the refund of the
   * rest. Returns the refund id to send after commit (or null).
   */
  private async cancel(
    tx: Tx,
    booking: Booking,
    mode: CancellationChargeMode,
    actor: { type: ActorType; user?: AuthUser; reason?: string },
  ): Promise<string | null> {
    if (!canTransition(booking.status, 'cancelled')) {
      throw new ConflictException(
        `A booking that is ${booking.status} cannot become cancelled`,
      );
    }
    const terms = await this.cancellationTerms(tx, booking, mode, new Date());
    await this.transition(tx, booking, 'cancelled', actor);
    await this.coupons.release(tx, booking.id);
    // Release the vendor and driver (SRS §38.4).
    await tx
      .update(bookingOffers)
      .set({
        status: 'withdrawn',
        respondedAt: new Date(),
        reason: 'Booking cancelled',
      })
      .where(
        and(
          eq(bookingOffers.bookingId, booking.id),
          inArray(bookingOffers.status, ['offered', 'accepted']),
        ),
      );
    await tx
      .update(driverAssignments)
      .set({
        isActive: false,
        endedAt: new Date(),
        endReason: 'Booking cancelled',
      })
      .where(
        and(
          eq(driverAssignments.bookingId, booking.id),
          eq(driverAssignments.isActive, true),
        ),
      );
    await cancelTrip(tx, booking.id, 'Booking cancelled');
    await tx
      .update(bookings)
      .set({
        cancellationChargePaise:
          terms.payment || booking.postpaid ? terms.chargePaise : null,
        cancellationPolicyId: terms.policyId,
      })
      .where(eq(bookings.id, booking.id));
    if (!terms.payment || terms.refundPaise <= 0) return null;
    return this.refunds.createPending(tx, {
      bookingId: booking.id,
      paymentId: terms.payment.id,
      amountPaise: terms.refundPaise,
      reason:
        terms.chargePaise > 0
          ? `Cancellation refund (charge ${terms.chargePercent}%)`
          : 'Cancellation refund',
      requestedBy: actor.user?.id,
    });
  }

  /**
   * Moves a locked booking to `to` if the lifecycle allows it, records the
   * history entry and, for staff, an audit entry.
   */
  private async transition(
    tx: Tx,
    booking: Booking,
    to: BookingStatus,
    actor: { type: ActorType; user?: AuthUser; reason?: string },
  ) {
    const from = booking.status;
    if (!canTransition(from, to)) {
      throw new ConflictException(
        `A booking that is ${from} cannot become ${to}`,
      );
    }
    const reason = actor.reason?.trim() || null;
    if ((to === 'cancelled' || isBackward(from, to)) && !reason) {
      throw new BadRequestException('A reason is required for this change');
    }
    await tx
      .update(bookings)
      .set({
        status: to,
        ...(to === 'cancelled'
          ? { cancelledAt: new Date(), cancelReason: reason }
          : {}),
      })
      .where(eq(bookings.id, booking.id));
    await tx.insert(bookingStatusHistory).values({
      bookingId: booking.id,
      fromStatus: from,
      toStatus: to,
      actorUserId: actor.user?.id ?? null,
      actorType: actor.type,
      reason,
    });
    if (actor.user) {
      await recordAudit(tx, {
        action: to === 'cancelled' ? 'bookings.delete' : 'bookings.edit',
        module: 'bookings',
        actor: actorOf(actor.user),
        entityType: 'booking',
        entityId: booking.id,
        previousValue: { status: from },
        newValue: { status: to },
        reason: reason ?? undefined,
      });
    }
  }

  /** Locks the booking row for this transaction (two changes can't interleave). */
  private async lock(tx: Tx, reference: string, customerUserId?: string) {
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.reference, reference),
          customerUserId
            ? eq(bookings.customerUserId, customerUserId)
            : undefined,
        ),
      )
      .for('update');
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  private query() {
    return this.db
      .select({ booking: bookings, serviceType: serviceTypes.key })
      .from(bookings)
      .innerJoin(serviceTypes, eq(serviceTypes.id, bookings.serviceTypeId))
      .$dynamic();
  }

  private async getById(id: string) {
    const [row] = await this.query().where(eq(bookings.id, id));
    return this.view(row.booking, row.serviceType);
  }

  private async findByIdempotencyKey(userId: string, key: string) {
    const [row] = await this.query().where(
      and(
        eq(bookings.customerUserId, userId),
        eq(bookings.idempotencyKey, key),
      ),
    );
    return row ? this.view(row.booking, row.serviceType) : null;
  }

  /** The booking as the API shows it: fare in rupees, as quoted. */
  view(booking: Booking, serviceType: string) {
    const snapshot = booking.fareSnapshot as FareSnapshot;
    return {
      reference: booking.reference,
      status: booking.status,
      serviceType,
      vehicleCategory: snapshot.vehicleCategory,
      pickup: { ...(booking.pickup as object), cityId: booking.pickupCityId },
      drop: booking.drop
        ? { ...(booking.drop as object), cityId: booking.dropCityId }
        : null,
      pickupAt: booking.pickupAt,
      returnAt: booking.returnAt,
      hours: booking.hours,
      passengers: booking.passengers,
      distanceKm: booking.distanceKm,
      passenger: {
        name: booking.passengerName,
        mobile: booking.passengerMobile,
        email: booking.passengerEmail,
      },
      specialNotes: booking.specialNotes,
      fare: fareView(snapshot.fare),
      coupons: (snapshot.coupons ?? []).map((c) => ({
        code: c.code,
        name: c.name,
        discount: toRupees(c.discountPaise),
      })),
      cancelledAt: booking.cancelledAt,
      cancellationCharge:
        booking.cancellationChargePaise === null
          ? null
          : toRupees(booking.cancellationChargePaise),
      cancelReason: booking.cancelReason,
      corporate: booking.corporateAccountId
        ? {
            accountId: booking.corporateAccountId,
            costCenter: booking.costCenter,
            postpaid: booking.postpaid,
            approvedAt: booking.approvedAt,
          }
        : null,
      createdAt: booking.createdAt,
    };
  }
}

function constraintOf(error: unknown): string | undefined {
  for (let e: any = error; e; e = e.cause) {
    if (typeof e.constraint === 'string') return e.constraint;
    const match = /constraint "([^"]+)"/.exec(String(e.message ?? ''));
    if (match) return match[1];
  }
  return undefined;
}
