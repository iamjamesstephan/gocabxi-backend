import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gte, inArray, lt, sql, sum } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { financialYear, gstSplit } from '../billing/billing-math.js';
import { toPaise, toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  creditNoteCounters,
  creditNotes,
  invoices,
  payments,
  refunds,
  vendorEarnings,
  type CreditNote,
  type Invoice,
} from '../database/schema.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { toCsv } from '../reports/report-period.js';
import { vendorPayout, type PayoutTerms } from '../settlements/payout-math.js';

type Tx = PgAsyncDatabase<any, any>;

export interface CreditNoteInput {
  /** Fare to credit, before GST (₹). */
  fareAmount?: number;
  /** Tolls/parking to credit (₹, no GST). */
  tollsAmount?: number;
  reason: string;
  /** Default true: refund the customer's payment. False: settled another way. */
  refund?: boolean;
  /** Take the vendor's share off their payout (only before settlement). */
  recoverFromVendor?: boolean;
}

/** `GCN/2627/000001`: a series of its own, within GST's 16 characters. */
export function creditNoteNumber(fy: string, n: number): string {
  const [start, end] = fy.split('-');
  return `GCN/${start.slice(2)}${end}/${String(n).padStart(6, '0')}`;
}

/**
 * Credit notes (GST): the only way to lower an invoice once issued, for a
 * fare correction or a goodwill refund. GST is reversed at the invoice's rate
 * and split the same way. The money goes back to the customer's payments,
 * or off a postpaid company's next statement.
 */
@Injectable()
export class CreditNotesService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly refunds: RefundsService,
  ) {}

  async issue(invoiceNumber: string, input: CreditNoteInput, user: AuthUser) {
    const reason = input.reason.trim();
    if (!reason) throw new BadRequestException('reason is required');
    const taxable = toPaise(input.fareAmount ?? 0);
    const nonTaxable = toPaise(input.tollsAmount ?? 0);
    if (taxable <= 0 && nonTaxable <= 0)
      throw new BadRequestException('Give fareAmount or tollsAmount to credit');

    const { id, refundIds } = await this.db.transaction(async (tx) => {
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(eq(invoices.number, invoiceNumber))
        .for('update');
      if (!invoice) throw new NotFoundException('Invoice not found');
      const [booking] = await tx
        .select()
        .from(bookings)
        .where(eq(bookings.id, invoice.bookingId));

      const before = await this.credited(tx, invoice.id);
      const fareLeft = invoice.taxablePaise - before.taxablePaise;
      const tollsLeft = invoice.nonTaxablePaise - before.nonTaxablePaise;
      if (taxable > fareLeft)
        throw new BadRequestException(
          `At most ₹${toRupees(fareLeft)} of the fare can still be credited`,
        );
      if (nonTaxable > tollsLeft)
        throw new BadRequestException(
          `At most ₹${toRupees(tollsLeft)} of tolls and parking can still be credited`,
        );
      // GST at the invoice's rate; the last credit takes what is left, so
      // the credits never add up to more GST than was charged.
      const invoiceTax =
        invoice.cgstPaise + invoice.sgstPaise + invoice.igstPaise;
      const taxLeft = invoiceTax - before.taxPaise;
      const tax =
        taxable === fareLeft
          ? taxLeft
          : Math.min(
              taxLeft,
              Math.round((taxable * invoice.gstRateBp) / 10_000),
            );
      const totalPaise = taxable + nonTaxable + tax;

      const settlement = booking.postpaid
        ? 'statement'
        : input.refund === false
          ? 'none'
          : 'refund';
      const recovery = input.recoverFromVendor
        ? await this.recoverFromVendor(tx, booking.id, taxable, nonTaxable)
        : 0;

      const fy = financialYear(new Date());
      const [counter] = await tx
        .insert(creditNoteCounters)
        .values({ financialYear: fy, lastNumber: 1 })
        .onConflictDoUpdate({
          target: creditNoteCounters.financialYear,
          set: { lastNumber: sql`${creditNoteCounters.lastNumber} + 1` },
        })
        .returning({ n: creditNoteCounters.lastNumber });
      const [note] = await tx
        .insert(creditNotes)
        .values({
          number: creditNoteNumber(fy, counter.n),
          financialYear: fy,
          invoiceId: invoice.id,
          bookingId: booking.id,
          issuedAt: new Date(),
          reason,
          taxablePaise: taxable,
          nonTaxablePaise: nonTaxable,
          ...gstSplit(tax, invoice.interState),
          totalPaise,
          settlement,
          vendorRecoveryPaise: recovery,
          createdBy: user.id,
        })
        .returning();
      const refundIds =
        settlement === 'refund'
          ? await this.refundPayments(tx, booking.id, totalPaise, note, user)
          : [];
      await recordAudit(tx, {
        action: 'invoices.credit_note',
        module: 'invoices',
        actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
        entityType: 'invoice',
        entityId: invoice.id,
        newValue: {
          creditNote: note.number,
          invoice: invoice.number,
          totalPaise,
          settlement,
          vendorRecoveryPaise: recovery,
        },
        reason,
      });
      return { id: note.id, refundIds };
    });
    for (const refundId of refundIds) await this.refunds.process(refundId);
    return this.get(id);
  }

  async get(id: string) {
    const [row] = await this.db
      .select({
        note: creditNotes,
        invoice: invoices,
        reference: bookings.reference,
      })
      .from(creditNotes)
      .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
      .innerJoin(bookings, eq(bookings.id, creditNotes.bookingId))
      .where(eq(creditNotes.id, id));
    if (!row) throw new NotFoundException('Credit note not found');
    return {
      ...this.view(row.note, row.invoice, row.reference),
      refunds: await this.refundsFor(row.note),
    };
  }

  async getByNumber(number: string) {
    const [row] = await this.db
      .select({ id: creditNotes.id })
      .from(creditNotes)
      .where(eq(creditNotes.number, number));
    if (!row) throw new NotFoundException('Credit note not found');
    return this.get(row.id);
  }

  /** A credit note on the customer's own booking. */
  async forCustomer(userId: string, reference: string, number: string) {
    const [row] = await this.db
      .select({ id: creditNotes.id })
      .from(creditNotes)
      .innerJoin(bookings, eq(bookings.id, creditNotes.bookingId))
      .where(
        and(
          eq(creditNotes.number, number),
          eq(bookings.reference, reference),
          eq(bookings.customerUserId, userId),
        ),
      );
    if (!row) throw new NotFoundException('Credit note not found');
    return this.get(row.id);
  }

  /** The credit note register for GST returns, IST dates inclusive. */
  async list(filter: { from?: string; to?: string }) {
    const day = (d: string) => new Date(`${d}T00:00:00+05:30`);
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    for (const [k, v] of [
      ['from', filter.from],
      ['to', filter.to],
    ] as const)
      if (v && !iso.test(v))
        throw new BadRequestException(`${k} must be a date (YYYY-MM-DD)`);
    const rows = await this.db
      .select({
        note: creditNotes,
        invoice: invoices,
        reference: bookings.reference,
      })
      .from(creditNotes)
      .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
      .innerJoin(bookings, eq(bookings.id, creditNotes.bookingId))
      .where(
        and(
          filter.from ? gte(creditNotes.issuedAt, day(filter.from)) : undefined,
          filter.to
            ? lt(
                creditNotes.issuedAt,
                new Date(day(filter.to).getTime() + 86_400_000),
              )
            : undefined,
        ),
      )
      .orderBy(desc(creditNotes.issuedAt))
      .limit(5000);
    return rows.map((r) => this.view(r.note, r.invoice, r.reference));
  }

  async csv(filter: { from?: string; to?: string }) {
    const rows = await this.list(filter);
    return toCsv(
      rows.map((n) => ({
        number: n.number,
        issuedAt: n.issuedAt,
        invoiceNumber: n.invoiceNumber,
        invoiceDate: n.invoiceDate,
        bookingReference: n.bookingReference,
        customer: n.customer.name,
        gstin: n.customer.gstin ?? '',
        placeOfSupply: n.placeOfSupply,
        taxableValue: n.taxableValue,
        nonTaxable: n.nonTaxable,
        cgst: n.cgst,
        sgst: n.sgst,
        igst: n.igst,
        total: n.total,
        reason: n.reason,
        settlement: n.settlement,
      })),
    );
  }

  /** For the invoice views: the credit notes against an invoice, oldest first. */
  async forInvoice(invoiceId: string) {
    const rows = await this.db
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.invoiceId, invoiceId))
      .orderBy(asc(creditNotes.issuedAt));
    return rows.map((n) => ({
      number: n.number,
      issuedAt: n.issuedAt,
      reason: n.reason,
      total: toRupees(n.totalPaise),
    }));
  }

  // --- Helpers ----------------------------------------------------------------------

  private async credited(tx: Tx, invoiceId: string) {
    const [row] = await tx
      .select({
        taxable: sum(creditNotes.taxablePaise).mapWith(Number),
        nonTaxable: sum(creditNotes.nonTaxablePaise).mapWith(Number),
        tax: sql<number>`coalesce(sum(${creditNotes.cgstPaise} + ${creditNotes.sgstPaise} + ${creditNotes.igstPaise}), 0)`.mapWith(
          Number,
        ),
      })
      .from(creditNotes)
      .where(eq(creditNotes.invoiceId, invoiceId));
    return {
      taxablePaise: row?.taxable ?? 0,
      nonTaxablePaise: row?.nonTaxable ?? 0,
      taxPaise: row?.tax ?? 0,
    };
  }

  /**
   * Refunds `amountPaise` across the booking's payments, largest first, each
   * up to what is left on it. Returns the refunds to send after commit.
   */
  private async refundPayments(
    tx: Tx,
    bookingId: string,
    amountPaise: number,
    note: CreditNote,
    user: AuthUser,
  ) {
    const paid = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.bookingId, bookingId),
          inArray(payments.status, ['paid', 'partially_refunded']),
        ),
      )
      .orderBy(desc(payments.amountPaise))
      .for('update');
    const used = await tx
      .select({
        paymentId: refunds.paymentId,
        total: sum(refunds.amountPaise).mapWith(Number),
      })
      .from(refunds)
      .where(
        and(
          eq(refunds.bookingId, bookingId),
          inArray(refunds.status, ['processed', 'pending', 'failed']),
        ),
      )
      .groupBy(refunds.paymentId);
    const usedBy = new Map(used.map((u) => [u.paymentId, u.total ?? 0]));
    const refundable = paid.reduce(
      (s, p) => s + Math.max(0, p.amountPaise - (usedBy.get(p.id) ?? 0)),
      0,
    );
    if (amountPaise > refundable)
      throw new BadRequestException(
        `Only ₹${toRupees(refundable)} can be refunded on this booking; issue it with refund: false if it was settled another way`,
      );
    const ids: string[] = [];
    let left = amountPaise;
    for (const p of paid) {
      const room = p.amountPaise - (usedBy.get(p.id) ?? 0);
      if (left <= 0 || room <= 0) continue;
      const amount = Math.min(room, left);
      ids.push(
        await this.refunds.createPending(tx, {
          bookingId,
          paymentId: p.id,
          amountPaise: amount,
          reason: `Credit note ${note.number}`,
          requestedBy: user.id,
        }),
      );
      left -= amount;
    }
    return ids;
  }

  /**
   * Lowers the vendor's unsettled earning by their share of the credit:
   * worked out again on the lower fare under the same terms.
   */
  private async recoverFromVendor(
    tx: Tx,
    bookingId: string,
    taxable: number,
    nonTaxable: number,
  ) {
    const [earning] = await tx
      .select()
      .from(vendorEarnings)
      .where(eq(vendorEarnings.bookingId, bookingId))
      .for('update');
    if (!earning)
      throw new ConflictException('This trip has no vendor earning to reduce');
    if (earning.status === 'in_settlement' || earning.status === 'settled')
      throw new ConflictException(
        'The vendor has been settled for this trip; recover it on their next settlement outside this credit note',
      );
    const farePaise = Math.max(0, earning.farePaise - taxable);
    const reimbursementsPaise = Math.max(
      0,
      earning.reimbursementsPaise - nonTaxable,
    );
    const amounts = earning.terms
      ? vendorPayout(
          farePaise,
          reimbursementsPaise,
          earning.terms as PayoutTerms,
        )
      : { commissionPaise: 0, payoutPaise: 0 };
    await tx
      .update(vendorEarnings)
      .set({
        farePaise,
        reimbursementsPaise,
        ...amounts,
        updatedAt: new Date(),
      })
      .where(eq(vendorEarnings.id, earning.id));
    return Math.max(0, earning.payoutPaise - amounts.payoutPaise);
  }

  private async refundsFor(note: CreditNote) {
    if (note.settlement !== 'refund') return [];
    const rows = await this.db
      .select()
      .from(refunds)
      .where(
        and(
          eq(refunds.bookingId, note.bookingId),
          eq(refunds.reason, `Credit note ${note.number}`),
        ),
      );
    return rows.map((r) => ({
      id: r.id,
      amount: toRupees(r.amountPaise),
      status: r.status,
    }));
  }

  private view(n: CreditNote, i: Invoice, reference: string) {
    const customer = i.customer as { name: string; gstin?: string | null };
    return {
      number: n.number,
      financialYear: n.financialYear,
      issuedAt: n.issuedAt,
      invoiceNumber: i.number,
      invoiceDate: i.issuedAt,
      bookingReference: reference,
      supplier: i.supplier,
      customer,
      placeOfSupply: i.placeOfSupply,
      interState: i.interState,
      sac: i.sac,
      reason: n.reason,
      taxableValue: toRupees(n.taxablePaise),
      nonTaxable: toRupees(n.nonTaxablePaise),
      gstRatePercent: i.gstRateBp / 100,
      cgst: toRupees(n.cgstPaise),
      sgst: toRupees(n.sgstPaise),
      igst: toRupees(n.igstPaise),
      total: toRupees(n.totalPaise),
      settlement: n.settlement,
      vendorRecovery: toRupees(n.vendorRecoveryPaise),
    };
  }
}
