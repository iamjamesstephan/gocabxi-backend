import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { BillingService } from '../billing/billing.service.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { DispatchService } from '../dispatch/dispatch.service.js';
import { refundView, RefundsService } from '../refunds/refunds.service.js';
import { toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  paymentEvents,
  payments,
  serviceTypes,
  type Payment,
} from '../database/schema.js';
import {
  GatewayError,
  isValidPaymentSignature,
  isValidWebhookSignature,
  PaymentsNotConfiguredError,
  RazorpayClient,
  type RazorpayRefund,
} from './razorpay.client.js';

type Tx = PgAsyncDatabase<any, any>;

/** The parts of a Razorpay payment entity the app reads. */
interface GatewayPayment {
  id: string;
  order_id: string;
  amount: number;
  method?: string;
  error_description?: string;
}

export function paymentView(p: Payment, bookingReference?: string) {
  return {
    id: p.id,
    bookingReference,
    amount: toRupees(p.amountPaise),
    currency: p.currency,
    status: p.status,
    gateway: p.gateway,
    gatewayOrderId: p.gatewayOrderId,
    gatewayPaymentId: p.gatewayPaymentId,
    method: p.method,
    failureReason: p.failureReason,
    paidAt: p.paidAt,
    createdAt: p.createdAt,
  };
}

/** Paid, not yet travelled: a fare increase from rescheduling can be paid now. */
const BEFORE_TRIP: string[] = [
  'payment_confirmed',
  'confirmed',
  'vendor_offered',
  'vendor_accepted',
  'driver_assigned',
  'driver_reached',
];

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger('Payments');

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly razorpay: RazorpayClient,
    private readonly bookingsService: BookingsService,
    private readonly refunds: RefundsService,
    private readonly dispatch: DispatchService,
    private readonly billing: BillingService,
  ) {}

  /**
   * Starts payment for the user's booking: a Razorpay order for the booking's
   * locked fare (never an amount from the app). An open order for the same
   * amount is reused, so a second tap doesn't create a second order.
   */
  async start(user: AuthUser, reference: string) {
    const [row] = await this.db
      .select({ booking: bookings, serviceType: serviceTypes.name })
      .from(bookings)
      .innerJoin(serviceTypes, eq(serviceTypes.id, bookings.serviceTypeId))
      .where(
        and(
          eq(bookings.reference, reference),
          eq(bookings.customerUserId, user.id),
        ),
      );
    if (!row) throw new NotFoundException('Booking not found');
    const { booking } = row;
    // Before the trip: the booked fare. After it: the balance of the final fare.
    let purpose: 'booking' | 'balance';
    let amountPaise: number;
    if (booking.postpaid) {
      throw new ConflictException(
        'This booking is billed to the company account',
      );
    }
    if (booking.status === 'pending_payment') {
      if (booking.pickupAt <= new Date()) {
        throw new ConflictException('The pickup time has passed');
      }
      purpose = 'booking';
      amountPaise = booking.totalPaise;
    } else if (booking.status === 'trip_completed') {
      const { balancePaise } = await this.billing.balance(this.db, booking.id);
      if (balancePaise <= 0)
        throw new ConflictException('Nothing is due on this booking');
      purpose = 'balance';
      amountPaise = balancePaise;
    } else if (BEFORE_TRIP.includes(booking.status)) {
      // Rescheduled to a higher fare: the difference can be paid before the trip.
      const paid = await this.billing.netPaid(this.db, booking.id);
      if (paid >= booking.totalPaise)
        throw new ConflictException('Nothing is due on this booking');
      purpose = 'balance';
      amountPaise = booking.totalPaise - paid;
    } else {
      throw new ConflictException('This booking is not awaiting payment');
    }

    let keyId: string;
    try {
      keyId = this.razorpay.keyId();
    } catch (error) {
      throw this.unavailable(error);
    }

    const [open] = await this.db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.bookingId, booking.id),
          eq(payments.status, 'initiated'),
          eq(payments.amountPaise, amountPaise),
          eq(payments.purpose, purpose),
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(1);

    let payment = open;
    if (!payment) {
      let order;
      try {
        order = await this.razorpay.createOrder({
          amountPaise,
          receipt:
            purpose === 'balance'
              ? `${booking.reference}-B`
              : booking.reference,
          notes: {
            bookingId: booking.id,
            bookingReference: booking.reference,
            purpose,
          },
        });
      } catch (error) {
        throw this.unavailable(error);
      }
      [payment] = await this.db
        .insert(payments)
        .values({
          bookingId: booking.id,
          amountPaise,
          purpose,
          gatewayOrderId: order.id,
        })
        .returning();
    }

    // What Razorpay Checkout needs (https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/).
    return {
      keyId,
      orderId: payment.gatewayOrderId,
      amount: toRupees(payment.amountPaise),
      amountPaise: payment.amountPaise,
      currency: payment.currency,
      bookingReference: booking.reference,
      name: 'GoCabxi',
      purpose,
      description: `${row.serviceType} – ${booking.reference}${purpose === 'balance' ? ' (balance)' : ''}`,
      prefill: {
        name: booking.passengerName,
        contact: booking.passengerMobile,
        email: booking.passengerEmail ?? undefined,
      },
    };
  }

  /**
   * Checkout's success callback, sent on by the app. Trusted only if the
   * signature matches; then the booking is confirmed.
   */
  async verifyCheckout(
    user: AuthUser,
    input: { orderId: string; paymentId: string; signature: string },
  ) {
    const [row] = await this.db
      .select({ payment: payments, reference: bookings.reference })
      .from(payments)
      .innerJoin(bookings, eq(bookings.id, payments.bookingId))
      .where(
        and(
          eq(payments.gatewayOrderId, input.orderId),
          eq(bookings.customerUserId, user.id),
        ),
      );
    if (!row) throw new NotFoundException('Payment not found');

    let secret: string;
    try {
      secret = this.razorpay.keySecret();
    } catch (error) {
      throw this.unavailable(error);
    }
    if (
      !isValidPaymentSignature(
        input.orderId,
        input.paymentId,
        input.signature,
        secret,
      )
    ) {
      this.logger.warn(`Invalid checkout signature for order ${input.orderId}`);
      throw new BadRequestException('Payment could not be verified');
    }

    await this.markPaid(row.payment.id, { id: input.paymentId }, 'checkout');
    return this.statusFor(row.payment.id, row.reference);
  }

  /**
   * Razorpay webhook (`payment.captured`, `order.paid`, `payment.failed`).
   * Verified against the raw body; each event id is processed once.
   */
  async handleWebhook(
    rawBody: Buffer | undefined,
    signature: string | undefined,
    eventIdHeader: string | undefined,
  ): Promise<{ status: 'processed' | 'duplicate' | 'ignored' }> {
    const secret = this.razorpay.webhookSecret();
    if (!secret) {
      this.logger.error(
        'Webhook received but RAZORPAY_WEBHOOK_SECRET is not set',
      );
      throw new ServiceUnavailableException('Webhook not configured');
    }
    if (
      !rawBody ||
      !signature ||
      !isValidWebhookSignature(rawBody, signature, secret)
    ) {
      this.logger.warn(
        'Rejected a webhook with a missing or invalid signature',
      );
      throw new BadRequestException('Invalid signature');
    }

    const event = JSON.parse(rawBody.toString('utf8')) as {
      event?: string;
      payload?: {
        payment?: { entity?: GatewayPayment };
        refund?: { entity?: RazorpayRefund };
      };
    };
    const type = event.event ?? 'unknown';
    const entity = event.payload?.payment?.entity;
    const eventId =
      eventIdHeader?.trim() ||
      createHash('sha256').update(rawBody).digest('hex').slice(0, 64);

    const [payment] = entity?.order_id
      ? await this.db
          .select()
          .from(payments)
          .where(eq(payments.gatewayOrderId, entity.order_id))
      : [];

    const inserted = await this.db
      .insert(paymentEvents)
      .values({
        id: eventId,
        gateway: 'razorpay',
        type,
        paymentId: payment?.id ?? null,
        payload: event,
      })
      .onConflictDoNothing({ target: paymentEvents.id })
      .returning({ id: paymentEvents.id });
    if (inserted.length === 0) return { status: 'duplicate' };

    if (type === 'refund.processed' || type === 'refund.failed') {
      const refund = event.payload?.refund?.entity;
      const known = refund && (await this.refunds.handleWebhookRefund(refund));
      return { status: known ? 'processed' : 'ignored' };
    }
    if (!payment || !entity) {
      this.logger.warn(`Webhook ${type} for an unknown order: ignored`);
      return { status: 'ignored' };
    }
    if (type === 'payment.captured' || type === 'order.paid') {
      await this.markPaid(payment.id, entity, 'webhook');
      return { status: 'processed' };
    }
    if (type === 'payment.failed') {
      await this.markFailed(payment.id, entity);
      return { status: 'processed' };
    }
    return { status: 'ignored' };
  }

  async listForBooking(user: AuthUser, reference: string) {
    const rows = await this.db
      .select({ payment: payments })
      .from(payments)
      .innerJoin(bookings, eq(bookings.id, payments.bookingId))
      .where(
        and(
          eq(bookings.reference, reference),
          eq(bookings.customerUserId, user.id),
        ),
      )
      .orderBy(desc(payments.createdAt));
    const refunds = await this.refunds.forPayments(
      rows.map((r) => r.payment.id),
    );
    return rows.map((r) => ({
      ...paymentView(r.payment, reference),
      refunds: (refunds.get(r.payment.id) ?? []).map((x) => refundView(x)),
    }));
  }

  /** Staff view (Super Admin UI §16). */
  async search(filter: { status?: string; reference?: string }) {
    const rows = await this.db
      .select({ payment: payments, reference: bookings.reference })
      .from(payments)
      .innerJoin(bookings, eq(bookings.id, payments.bookingId))
      .where(
        and(
          filter.status
            ? eq(payments.status, filter.status as Payment['status'])
            : undefined,
          filter.reference
            ? eq(bookings.reference, filter.reference.trim().toUpperCase())
            : undefined,
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(100);
    return rows.map((r) => paymentView(r.payment, r.reference));
  }

  // --- Helpers ---------------------------------------------------------------

  /**
   * Marks a payment paid (once) and confirms its booking, in one transaction.
   * A webhook amount that differs from the order is not trusted. A payment for
   * a booking no longer awaiting payment is recorded and flagged for refund.
   */
  private async markPaid(
    paymentId: string,
    gateway: Partial<GatewayPayment> & { id: string },
    source: 'checkout' | 'webhook',
  ) {
    const outcome = await this.db.transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, paymentId))
        .for('update');
      if (
        !payment ||
        (payment.status !== 'initiated' && payment.status !== 'failed')
      ) {
        return null; // already done
      }

      if (
        gateway.amount !== undefined &&
        gateway.amount !== payment.amountPaise
      ) {
        this.logger.error(
          `Amount mismatch on ${payment.gatewayOrderId}: paid ${gateway.amount}, expected ${payment.amountPaise}`,
        );
        await this.flag(tx, payment, 'payments.amount_mismatch', {
          expectedPaise: payment.amountPaise,
          gatewayPaise: gateway.amount,
        });
        return null;
      }

      await tx
        .update(payments)
        .set({
          status: 'paid',
          gatewayPaymentId: gateway.id,
          method: gateway.method ?? payment.method,
          paidAt: new Date(),
          failureReason: null,
        })
        .where(eq(payments.id, payment.id));
      await recordAudit(tx, {
        action: 'payments.paid',
        module: 'payments',
        entityType: 'payment',
        entityId: payment.id,
        newValue: {
          amountPaise: payment.amountPaise,
          gatewayOrderId: payment.gatewayOrderId,
          gatewayPaymentId: gateway.id,
          source,
        },
      });

      if (payment.purpose === 'balance') {
        return {
          refundId: null,
          confirmedBookingId: null,
          balanceBookingId: payment.bookingId,
        };
      }
      const before = await this.bookingsService.confirmPaid(
        tx,
        payment.bookingId,
      );
      if (before !== 'pending_payment') {
        this.logger.warn(
          `Payment ${gateway.id} received for a booking that was ${before}: refund needed`,
        );
        await this.flag(tx, payment, 'payments.refund_needed', {
          bookingStatus: before,
          gatewayPaymentId: gateway.id,
        });
        const refundId = await this.refunds.createPending(tx, {
          bookingId: payment.bookingId,
          paymentId: payment.id,
          amountPaise: payment.amountPaise,
          reason: `Paid after the booking was ${before}`,
        });
        return { refundId, confirmedBookingId: null, balanceBookingId: null };
      }
      return {
        refundId: null,
        confirmedBookingId: payment.bookingId,
        balanceBookingId: null,
      };
    });
    // Network work happens after commit: the refund call (kept for Finance to
    // retry on failure) and offering the newly confirmed booking to a vendor.
    if (outcome?.refundId) await this.refunds.process(outcome.refundId);
    if (outcome?.balanceBookingId) {
      await this.billing
        .afterBalancePaid(outcome.balanceBookingId)
        .catch((e: unknown) =>
          this.logger.error(
            `Invoice after balance failed: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
    }
    if (outcome?.confirmedBookingId) {
      await this.dispatch
        .autoOffer(outcome.confirmedBookingId)
        .catch((e: unknown) =>
          this.logger.error(
            `Auto-offer failed: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
    }
  }

  private async markFailed(paymentId: string, gateway: GatewayPayment) {
    await this.db
      .update(payments)
      .set({
        status: 'failed',
        gatewayPaymentId: gateway.id,
        method: gateway.method ?? null,
        failureReason:
          gateway.error_description?.slice(0, 500) ?? 'Payment failed',
      })
      .where(and(eq(payments.id, paymentId), eq(payments.status, 'initiated')));
  }

  /** Something Finance must look at (refund, mismatch), in the audit log. */
  private async flag(tx: Tx, payment: Payment, action: string, detail: object) {
    await recordAudit(tx, {
      action,
      module: 'payments',
      result: 'failure',
      entityType: 'payment',
      entityId: payment.id,
      metadata: { bookingId: payment.bookingId, ...detail },
    });
  }

  private async statusFor(paymentId: string, reference: string) {
    const [row] = await this.db
      .select({ payment: payments, bookingStatus: bookings.status })
      .from(payments)
      .innerJoin(bookings, eq(bookings.id, payments.bookingId))
      .where(eq(payments.id, paymentId));
    return {
      payment: paymentView(row.payment, reference),
      bookingStatus: row.bookingStatus,
    };
  }

  private unavailable(error: unknown) {
    if (error instanceof PaymentsNotConfiguredError) {
      this.logger.error(
        'Payments not configured: set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET',
      );
      return new ServiceUnavailableException('Online payment is not available');
    }
    if (error instanceof GatewayError) {
      return new ServiceUnavailableException(
        'The payment service is not responding. Try again shortly.',
      );
    }
    return error;
  }
}
