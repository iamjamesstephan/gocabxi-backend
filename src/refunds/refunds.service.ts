import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, inArray, sum } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  payments,
  refunds,
  type Refund,
} from '../database/schema.js';
import {
  RazorpayClient,
  type RazorpayRefund,
} from '../payments/razorpay.client.js';

type Tx = PgAsyncDatabase<any, any>;

export function refundView(r: Refund, bookingReference?: string) {
  return {
    id: r.id,
    bookingReference,
    amount: toRupees(r.amountPaise),
    status: r.status,
    gatewayRefundId: r.gatewayRefundId,
    reason: r.reason,
    failureReason: r.failureReason,
    attempts: r.attempts,
    processedAt: r.processedAt,
    createdAt: r.createdAt,
  };
}

/**
 * Refunds through Razorpay (SRS PAY/refunds, BR-019: money goes back by refund,
 * never by editing records). A refund row is created inside the transaction
 * that decides it; the gateway call happens after commit (no network inside a
 * transaction), and a failed call can be retried.
 */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger('Refunds');

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly razorpay: RazorpayClient,
  ) {}

  /** Records a refund to send; call `process(id)` after the transaction commits. */
  async createPending(
    tx: Tx,
    input: {
      bookingId: string;
      paymentId: string;
      amountPaise: number;
      reason: string;
      requestedBy?: string;
    },
  ): Promise<string> {
    const [row] = await tx
      .insert(refunds)
      .values({
        bookingId: input.bookingId,
        paymentId: input.paymentId,
        amountPaise: input.amountPaise,
        reason: input.reason,
        requestedBy: input.requestedBy ?? null,
      })
      .returning({ id: refunds.id });
    await recordAudit(tx, {
      action: 'refunds.refund',
      module: 'refunds',
      actor: undefined,
      entityType: 'refund',
      entityId: row.id,
      newValue: {
        bookingId: input.bookingId,
        paymentId: input.paymentId,
        amountPaise: input.amountPaise,
        reason: input.reason,
      },
    });
    return row.id;
  }

  /**
   * Sends a pending or failed refund to Razorpay. On a retry it first looks for
   * a refund already made with this id, so a lost answer never refunds twice.
   * Never throws: a failure is stored on the refund for Finance to retry.
   */
  async process(refundId: string): Promise<Refund> {
    const [row] = await this.db
      .select({ refund: refunds, gatewayPaymentId: payments.gatewayPaymentId })
      .from(refunds)
      .innerJoin(payments, eq(payments.id, refunds.paymentId))
      .where(eq(refunds.id, refundId));
    if (!row) throw new NotFoundException('Refund not found');
    const { refund } = row;
    if (refund.gatewayRefundId || refund.status === 'processed') return refund;

    await this.db
      .update(refunds)
      .set({ attempts: refund.attempts + 1 })
      .where(eq(refunds.id, refund.id));

    let gateway: RazorpayRefund;
    try {
      if (!row.gatewayPaymentId)
        throw new Error('The payment has no gateway id');
      const earlier =
        refund.attempts > 0
          ? (await this.razorpay.listRefunds(row.gatewayPaymentId)).find(
              (r) => r.notes?.refund_id === refund.id,
            )
          : undefined;
      gateway =
        earlier ??
        (await this.razorpay.createRefund({
          gatewayPaymentId: row.gatewayPaymentId,
          amountPaise: refund.amountPaise,
          notes: { refund_id: refund.id, booking_id: refund.bookingId },
        }));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Refund ${refund.id} failed: ${reason}`);
      const [failed] = await this.db
        .update(refunds)
        .set({ status: 'failed', failureReason: reason.slice(0, 500) })
        .where(eq(refunds.id, refund.id))
        .returning();
      return failed;
    }
    return this.applyGateway(refund.id, gateway);
  }

  /** Razorpay webhook `refund.processed` / `refund.failed`. */
  async handleWebhookRefund(entity: RazorpayRefund): Promise<boolean> {
    const [refund] = await this.db
      .select()
      .from(refunds)
      .where(
        entity.notes?.refund_id && isUuid(entity.notes.refund_id)
          ? eq(refunds.id, entity.notes.refund_id)
          : eq(refunds.gatewayRefundId, entity.id),
      );
    if (!refund) return false;
    await this.applyGateway(refund.id, entity);
    return true;
  }

  async list(filter: { status?: string }) {
    const rows = await this.db
      .select({ refund: refunds, reference: bookings.reference })
      .from(refunds)
      .innerJoin(bookings, eq(bookings.id, refunds.bookingId))
      .where(
        filter.status
          ? eq(refunds.status, filter.status as Refund['status'])
          : undefined,
      )
      .orderBy(desc(refunds.createdAt))
      .limit(100);
    return rows.map((r) => refundView(r.refund, r.reference));
  }

  /** Finance retries a failed refund (`refunds.refund`); audited. */
  async retry(id: string, user: AuthUser) {
    const [refund] = await this.db
      .select()
      .from(refunds)
      .where(eq(refunds.id, id));
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== 'failed') {
      throw new ConflictException('Only a failed refund can be retried');
    }
    await this.db
      .update(refunds)
      .set({ status: 'pending', failureReason: null })
      .where(eq(refunds.id, id));
    await recordAudit(this.db, {
      action: 'refunds.refund',
      module: 'refunds',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType: 'refund',
      entityId: id,
      reason: 'Retry',
    });
    const after = await this.process(id);
    const [booking] = await this.db
      .select({ reference: bookings.reference })
      .from(bookings)
      .where(eq(bookings.id, after.bookingId));
    return refundView(after, booking?.reference);
  }

  /** Refunds of the given payments, newest first, for payment views. */
  async forPayments(paymentIds: string[]): Promise<Map<string, Refund[]>> {
    const byPayment = new Map<string, Refund[]>();
    if (paymentIds.length === 0) return byPayment;
    const rows = await this.db
      .select()
      .from(refunds)
      .where(inArray(refunds.paymentId, paymentIds))
      .orderBy(desc(refunds.createdAt));
    for (const r of rows) {
      byPayment.set(r.paymentId, [...(byPayment.get(r.paymentId) ?? []), r]);
    }
    return byPayment;
  }

  // --- Helpers ---------------------------------------------------------------

  /** Stores what the gateway says about a refund, then the payment's refund status. */
  private async applyGateway(refundId: string, gateway: RazorpayRefund) {
    return this.db.transaction(async (tx) => {
      const status =
        gateway.status === 'processed'
          ? 'processed'
          : gateway.status === 'failed'
            ? 'failed'
            : 'pending';
      const [updated] = await tx
        .update(refunds)
        .set({
          gatewayRefundId: gateway.id,
          status,
          failureReason: status === 'failed' ? 'Refused by the gateway' : null,
          processedAt: status === 'processed' ? new Date() : null,
        })
        .where(eq(refunds.id, refundId))
        .returning();
      await this.updatePaymentStatus(tx, updated.paymentId);
      return updated;
    });
  }

  /** `refunded` when processed refunds cover the payment, else `partially_refunded`. */
  private async updatePaymentStatus(tx: Tx, paymentId: string) {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId))
      .for('update');
    if (
      !payment ||
      payment.status === 'initiated' ||
      payment.status === 'failed'
    ) {
      return;
    }
    const [{ refunded }] = await tx
      .select({ refunded: sum(refunds.amountPaise).mapWith(Number) })
      .from(refunds)
      .where(
        and(eq(refunds.paymentId, paymentId), eq(refunds.status, 'processed')),
      );
    const total = refunded ?? 0;
    const status =
      total >= payment.amountPaise
        ? 'refunded'
        : total > 0
          ? 'partially_refunded'
          : 'paid';
    if (status !== payment.status) {
      await tx
        .update(payments)
        .set({ status })
        .where(eq(payments.id, paymentId));
    }
  }
}

const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
