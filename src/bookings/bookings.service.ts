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
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation } from '../database/pg-errors.js';
import {
  bookings,
  bookingStatusHistory,
  quotes,
  serviceTypes,
  type Booking,
} from '../database/schema.js';
import { fareView } from '../pricing/pricing.service.js';
import type { QuoteOption } from '../quotes/quotes.service.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';
import {
  canTransition,
  COMPLETED_STATUSES,
  isBackward,
  newBookingReference,
  type BookingStatus,
} from './booking-status.js';
import type { CreateBookingDto } from './bookings.dto.js';

type Tx = PgAsyncDatabase<any, any>;
type ActorType = 'customer' | 'staff' | 'system';
export type BookingFilter = 'upcoming' | 'completed' | 'cancelled';

/** What a booking stores about its fare (paise), from the quote option. */
interface FareSnapshot {
  pricingRuleId: string;
  vehicleCategory: QuoteOption['vehicleCategory'];
  fare: QuoteOption['fare'];
  quotedAt: string;
}

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

@Injectable()
export class BookingsService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /**
   * Books a quote option for the signed-in user. The fare is copied from the
   * quote (never recalculated). A quote is booked once; repeating the request
   * with the same `idempotencyKey` returns the first booking.
   */
  async create(
    user: AuthUser,
    body: CreateBookingDto,
    idempotencyKey?: string,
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

    const snapshot: FareSnapshot = {
      pricingRuleId: option.pricingRuleId,
      vehicleCategory: option.vehicleCategory,
      fare: option.fare,
      quotedAt: quote.createdAt.toISOString(),
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const id = await this.db.transaction(async (tx) => {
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
              totalPaise: option.fare.totalPaise,
              idempotencyKey: idempotencyKey ?? null,
            })
            .returning({ id: bookings.id, reference: bookings.reference });
          await tx.insert(bookingStatusHistory).values({
            bookingId: booking.id,
            toStatus: 'pending_payment',
            actorUserId: user.id,
            actorType: 'customer',
          });
          await tx
            .update(quotes)
            .set({ customerUserId: user.id })
            .where(eq(quotes.id, quote.id));
          await recordAudit(tx, {
            action: 'bookings.create',
            module: 'bookings',
            actor: actorOf(user),
            entityType: 'booking',
            entityId: booking.id,
            newValue: {
              reference: booking.reference,
              quoteId: quote.id,
              vehicleCategoryId: option.vehicleCategory.id,
              totalPaise: option.fare.totalPaise,
            },
          });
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
    return rows.map((r) => this.view(r.booking, r.serviceType));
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
    return this.view(row.booking, row.serviceType);
  }

  /** Customer cancellation before the trip starts (charges come with payments). */
  async cancelForCustomer(user: AuthUser, reference: string, reason?: string) {
    await this.db.transaction(async (tx) => {
      const booking = await this.lock(tx, reference, user.id);
      await this.transition(tx, booking, 'cancelled', {
        type: 'customer',
        user,
        reason: reason?.trim() || 'Cancelled by customer',
      });
    });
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
    return {
      ...this.view(row.booking, row.serviceType),
      customerUserId: row.booking.customerUserId,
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
  ) {
    await this.db.transaction(async (tx) => {
      const booking = await this.lock(tx, reference);
      await this.transition(tx, booking, to, { type: 'staff', user, reason });
    });
    return this.getForStaff(reference);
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

  // --- Helpers ---------------------------------------------------------------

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
      cancelledAt: booking.cancelledAt,
      cancelReason: booking.cancelReason,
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
