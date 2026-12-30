import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gte, inArray, lt, sql, sum } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { toPaise, toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  corporateAccounts,
  creditNotes,
  cities,
  finalFares,
  invoiceCounters,
  invoices,
  payments,
  refunds,
  trips,
  users,
  type Booking,
  type FinalFare,
  type Invoice,
} from '../database/schema.js';
import type { FareBreakdown } from '../pricing/fare-calculator.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { recordEarning } from '../settlements/earnings.js';
import {
  financialYear,
  finalFare,
  gstSplit,
  invoiceNumber,
  type ExtraLine,
} from './billing-math.js';

type Tx = PgAsyncDatabase<any, any>;

interface InvoiceLine {
  description: string;
  amountPaise: number;
  taxable: boolean;
}

const fareOf = (b: Booking) => (b.fareSnapshot as { fare: FareBreakdown }).fare;

/**
 * Final fare after the trip, the balance to collect, and the GST tax invoice
 * (SRS §19). Invoices are issued once the booking is paid in full, and never
 * edited afterwards (BR-019).
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger('Billing');

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly bookingsService: BookingsService,
    private readonly settings: SettingsService,
    private readonly refundsService: RefundsService,
  ) {}

  /**
   * Inside the trip-completion transaction: works out the final fare and, if
   * nothing is left to pay, issues the invoice.
   */
  async onTripCompleted(tx: Tx, bookingId: string): Promise<void> {
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    await this.compute(tx, booking, { waived: [], adjustmentPaise: 0 });
    await this.tryIssue(tx, bookingId);
  }

  /** After a balance payment: issue the invoice if the booking is now paid in full. */
  async afterBalancePaid(bookingId: string): Promise<void> {
    await this.db.transaction((tx) => this.tryIssue(tx, bookingId));
  }

  /** What the customer owes now: final total less what was paid (net of refunds). */
  async balance(db: Tx, bookingId: string) {
    const [fare] = await db
      .select()
      .from(finalFares)
      .where(eq(finalFares.bookingId, bookingId));
    const paid = await this.netPaid(db, bookingId);
    const total = fare?.totalPaise ?? null;
    return {
      totalPaise: total,
      paidPaise: paid,
      balancePaise: total === null ? 0 : total - paid,
    };
  }

  /**
   * Operations waive extras or add an adjustment (PRICE-013: reason required,
   * audited) before the invoice is issued. Anything paid above the new total is
   * refunded.
   */
  async adjust(
    reference: string,
    input: { waive?: string[]; adjustment?: number; reason: string },
    user: AuthUser,
  ) {
    const reason = input.reason?.trim();
    if (!reason) throw new BadRequestException('A reason is required');
    const refundId = await this.db.transaction(async (tx) => {
      const [booking] = await tx
        .select()
        .from(bookings)
        .where(eq(bookings.reference, reference))
        .for('update');
      if (!booking) throw new NotFoundException('Booking not found');
      if (booking.status !== 'trip_completed') {
        throw new ConflictException(
          booking.status === 'invoice_generated' || booking.status === 'settled'
            ? 'The invoice is already issued; corrections need a credit note'
            : 'The final fare is set when the trip is completed',
        );
      }
      const [before] = await tx
        .select()
        .from(finalFares)
        .where(eq(finalFares.bookingId, booking.id));
      const after = await this.compute(tx, booking, {
        waived: input.waive ?? [],
        adjustmentPaise:
          input.adjustment !== undefined ? toPaise(input.adjustment) : 0,
        reason,
        user,
      });
      await recordAudit(tx, {
        action: 'pricing.edit',
        module: 'pricing',
        actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
        entityType: 'booking',
        entityId: booking.id,
        previousValue: {
          finalTotalPaise: before?.totalPaise,
          waived: before?.waived,
          adjustmentPaise: before?.adjustmentPaise,
        },
        newValue: {
          finalTotalPaise: after.totalPaise,
          waived: after.waived,
          adjustmentPaise: after.adjustmentPaise,
        },
        reason,
      });

      const paid = await this.netPaid(tx, booking.id);
      let refund: string | null = null;
      if (paid > after.totalPaise) {
        const [payment] = await tx
          .select()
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
          refund = await this.refundsService.createPending(tx, {
            bookingId: booking.id,
            paymentId: payment.id,
            amountPaise: paid - after.totalPaise,
            reason: `Final fare adjusted: ${reason}`,
            requestedBy: user.id,
          });
        }
      }
      if (!refund) await this.tryIssue(tx, booking.id);
      return refund;
    });
    if (refundId) {
      const done = await this.refundsService.process(refundId);
      // An invoice can be issued only once the over-payment has gone back.
      if (done.status === 'processed') {
        await this.db.transaction(async (tx) => {
          const [b] = await tx
            .select({ id: bookings.id })
            .from(bookings)
            .where(eq(bookings.reference, reference));
          await this.tryIssue(tx, b.id);
        });
      }
    }
    return this.finalFareView(reference);
  }

  /** Issues the invoice now if possible (e.g. after the company details are set). */
  async issueByReference(reference: string) {
    const issued = await this.db.transaction(async (tx) => {
      const [booking] = await tx
        .select()
        .from(bookings)
        .where(eq(bookings.reference, reference));
      if (!booking) throw new NotFoundException('Booking not found');
      return this.tryIssue(tx, booking.id, true);
    });
    return this.invoiceView(issued!);
  }

  // --- Views ------------------------------------------------------------------------

  async finalFareView(reference: string, customerUserId?: string) {
    const [booking] = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.reference, reference),
          customerUserId
            ? eq(bookings.customerUserId, customerUserId)
            : undefined,
        ),
      );
    if (!booking) throw new NotFoundException('Booking not found');
    const [fare] = await this.db
      .select()
      .from(finalFares)
      .where(eq(finalFares.bookingId, booking.id));
    if (!fare)
      throw new NotFoundException(
        'The final fare is ready when the trip is completed',
      );
    const { paidPaise, balancePaise } = await this.balance(this.db, booking.id);
    const [invoice] = await this.db
      .select({ number: invoices.number })
      .from(invoices)
      .where(eq(invoices.bookingId, booking.id));
    return {
      reference: booking.reference,
      bookingStatus: booking.status,
      bookedTotal: toRupees(fare.bookedTotalPaise),
      extras: (fare.extras as ExtraLine[]).map((e) => ({
        code: e.code,
        label: e.label,
        amount: toRupees(e.amountPaise),
        taxable: e.taxable,
      })),
      extrasTax: toRupees(fare.extrasTaxPaise),
      total: toRupees(fare.totalPaise),
      paid: toRupees(paidPaise),
      balanceDue: toRupees(Math.max(0, balancePaise)),
      basis: fare.basis,
      waived: fare.waived,
      adjustmentReason: fare.adjustmentReason,
      invoiceNumber: invoice?.number ?? null,
    };
  }

  async invoiceForCustomer(reference: string, userId: string) {
    const [row] = await this.db
      .select({ invoice: invoices })
      .from(invoices)
      .innerJoin(bookings, eq(bookings.id, invoices.bookingId))
      .where(
        and(
          eq(bookings.reference, reference),
          eq(bookings.customerUserId, userId),
        ),
      );
    if (!row) throw new NotFoundException('No invoice yet for this booking');
    return this.withCreditNotes(row.invoice, reference);
  }

  async invoiceByNumber(number: string) {
    const [row] = await this.db
      .select({ invoice: invoices, reference: bookings.reference })
      .from(invoices)
      .innerJoin(bookings, eq(bookings.id, invoices.bookingId))
      .where(eq(invoices.number, number));
    if (!row) throw new NotFoundException('Invoice not found');
    return this.withCreditNotes(row.invoice, row.reference);
  }

  async listInvoices(filter: { from?: string; to?: string }) {
    const rows = await this.db
      .select({ invoice: invoices, reference: bookings.reference })
      .from(invoices)
      .innerJoin(bookings, eq(bookings.id, invoices.bookingId))
      .where(
        and(
          filter.from
            ? gte(invoices.issuedAt, new Date(filter.from))
            : undefined,
          filter.to ? lt(invoices.issuedAt, new Date(filter.to)) : undefined,
        ),
      )
      .orderBy(desc(invoices.issuedAt))
      .limit(200);
    return rows.map((r) => this.invoiceView(r.invoice, r.reference));
  }

  /** The invoice with the credit notes against it and what it comes to now. */
  private async withCreditNotes(i: Invoice, reference: string) {
    const notes = await this.db
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.invoiceId, i.id))
      .orderBy(asc(creditNotes.issuedAt));
    const credited = notes.reduce((s, n) => s + n.totalPaise, 0);
    return {
      ...this.invoiceView(i, reference),
      creditNotes: notes.map((n) => ({
        number: n.number,
        issuedAt: n.issuedAt,
        reason: n.reason,
        total: toRupees(n.totalPaise),
      })),
      netTotal: toRupees(i.totalPaise - credited),
    };
  }

  invoiceView(i: Invoice, bookingReference?: string) {
    return {
      number: i.number,
      financialYear: i.financialYear,
      bookingReference,
      issuedAt: i.issuedAt,
      supplier: i.supplier,
      customer: i.customer,
      placeOfSupply: i.placeOfSupply,
      interState: i.interState,
      sac: i.sac,
      lines: (i.lines as InvoiceLine[]).map((l) => ({
        description: l.description,
        amount: toRupees(l.amountPaise),
        taxable: l.taxable,
      })),
      taxableValue: toRupees(i.taxablePaise),
      nonTaxable: toRupees(i.nonTaxablePaise),
      gstRatePercent: i.gstRateBp / 100,
      cgst: toRupees(i.cgstPaise),
      sgst: toRupees(i.sgstPaise),
      igst: toRupees(i.igstPaise),
      total: toRupees(i.totalPaise),
      paid: toRupees(i.paidPaise),
    };
  }

  // --- Helpers ----------------------------------------------------------------------

  /** Recomputes and stores the final fare of a completed trip. */
  private async compute(
    tx: Tx,
    booking: Booking,
    opts: {
      waived: string[];
      adjustmentPaise: number;
      reason?: string;
      user?: AuthUser;
    },
  ): Promise<FinalFare> {
    const [trip] = await tx
      .select()
      .from(trips)
      .where(eq(trips.bookingId, booking.id));
    if (!trip) throw new ConflictException('This booking has no trip');
    const fare = fareOf(booking);
    const result = finalFare(
      fare,
      {
        actualKm: trip.actualKm,
        waitingMinutes: trip.waitingMinutes,
        tollPaise: trip.tollPaise,
        parkingPaise: trip.parkingPaise,
      },
      {
        toleranceKm: await this.settings.extraKmToleranceKm(tx),
        waived: opts.waived,
        adjustmentPaise: opts.adjustmentPaise,
      },
    );
    if (result.totalPaise < 0)
      throw new BadRequestException('The final fare cannot be negative');
    const values = {
      bookingId: booking.id,
      bookedTotalPaise: fare.totalPaise,
      extras: result.extras,
      extrasTaxPaise: result.extrasTaxPaise,
      totalPaise: result.totalPaise,
      taxRateBp: fare.taxRateBp,
      basis: result.basis,
      waived: opts.waived,
      adjustmentPaise: opts.adjustmentPaise,
      adjustmentReason: opts.reason ?? null,
      adjustedBy: opts.user?.id ?? null,
    };
    const [row] = await tx
      .insert(finalFares)
      .values(values)
      .onConflictDoUpdate({
        target: finalFares.bookingId,
        set: { ...values, updatedAt: sql`now()` },
      })
      .returning();
    return row;
  }

  /**
   * Issues the invoice when the trip is completed, the final fare is paid in
   * full and the company details are set. `strict` explains why not (for the
   * manual endpoint); otherwise it quietly waits.
   */
  private async tryIssue(
    tx: Tx,
    bookingId: string,
    strict = false,
  ): Promise<Invoice | null> {
    const fail = (message: string) => {
      if (strict) throw new ConflictException(message);
      return null;
    };
    const [existing] = await tx
      .select()
      .from(invoices)
      .where(eq(invoices.bookingId, bookingId));
    if (existing) return existing;
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .for('update');
    if (booking.status !== 'trip_completed')
      return fail('The trip is not completed');
    const [fare] = await tx
      .select()
      .from(finalFares)
      .where(eq(finalFares.bookingId, bookingId));
    if (!fare) return fail('The final fare is not ready');
    const [open] = await tx
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(
          eq(refunds.bookingId, bookingId),
          inArray(refunds.status, ['pending', 'failed']),
        ),
      )
      .limit(1);
    if (open) return fail('A refund on this booking is still pending');
    const paid = await this.netPaid(tx, bookingId);
    // Postpaid company bookings are paid on the company's statement (CORP-003).
    if (!booking.postpaid && paid < fare.totalPaise) {
      return fail(`₹${toRupees(fare.totalPaise - paid)} is still due`);
    }
    const company = await this.settings.company(tx);
    if (!company) {
      this.logger.warn(
        `Invoice for ${booking.reference} waits: set the company legal name, GSTIN and state`,
      );
      return fail(
        'Set the company legal name, GSTIN and state in settings first',
      );
    }

    const [city] = await tx
      .select({ state: cities.state })
      .from(cities)
      .where(eq(cities.id, booking.pickupCityId));
    const [customer] = await tx
      .select({
        name: users.fullName,
        mobile: users.mobile,
        email: users.email,
      })
      .from(users)
      .where(eq(users.id, booking.customerUserId));
    const [company_] = booking.corporateAccountId
      ? await tx
          .select()
          .from(corporateAccounts)
          .where(eq(corporateAccounts.id, booking.corporateAccountId))
      : [];
    const booked = fareOf(booking);
    const lines: InvoiceLine[] = [
      ...booked.lines
        .filter((l) => l.code !== 'tax')
        .map((l) => ({
          description: l.label,
          amountPaise: l.amountPaise,
          taxable: true,
        })),
      ...(fare.extras as ExtraLine[]).map((e) => ({
        description: e.label,
        amountPaise: e.amountPaise,
        taxable: e.taxable,
      })),
    ];
    const taxablePaise = lines
      .filter((l) => l.taxable)
      .reduce((s, l) => s + l.amountPaise, 0);
    const nonTaxablePaise = lines
      .filter((l) => !l.taxable)
      .reduce((s, l) => s + l.amountPaise, 0);
    const taxPaise = booked.taxPaise + fare.extrasTaxPaise;
    const placeOfSupply = city?.state ?? company.state;
    const interState =
      placeOfSupply.trim().toLowerCase() !== company.state.trim().toLowerCase();

    const now = new Date();
    const fy = financialYear(now);
    const [counter] = await tx
      .insert(invoiceCounters)
      .values({ financialYear: fy, lastNumber: 1 })
      .onConflictDoUpdate({
        target: invoiceCounters.financialYear,
        set: { lastNumber: sql`${invoiceCounters.lastNumber} + 1` },
      })
      .returning({ n: invoiceCounters.lastNumber });

    const [invoice] = await tx
      .insert(invoices)
      .values({
        number: invoiceNumber(fy, counter.n),
        financialYear: fy,
        bookingId,
        issuedAt: now,
        supplier: company,
        customer: company_
          ? {
              // B2B: billed to the company, with its GSTIN (CORP-005).
              name: company_.legalName,
              gstin: company_.gstin,
              address: company_.billingAddress,
              state: company_.billingState,
              email: company_.billingEmail,
              accountCode: company_.code,
              employee: customer?.name ?? null,
              costCenter: booking.costCenter,
              passengerName: booking.passengerName,
            }
          : {
              name: customer?.name || booking.passengerName,
              mobile: customer?.mobile ?? booking.passengerMobile,
              email: customer?.email ?? booking.passengerEmail,
              passengerName: booking.passengerName,
            },
        placeOfSupply,
        interState,
        sac: company.sac,
        lines,
        taxablePaise,
        nonTaxablePaise,
        gstRateBp: fare.taxRateBp,
        ...gstSplit(taxPaise, interState),
        totalPaise: fare.totalPaise,
        paidPaise: paid,
      })
      .returning();
    // What the vendor earns from this trip (settled later in a batch).
    await recordEarning(tx, invoice);
    await this.bookingsService.move(tx, bookingId, 'invoice_generated', {
      type: 'system',
      reason: `Invoice ${invoice.number}`,
    });
    await recordAudit(tx, {
      action: 'invoices.create',
      module: 'invoices',
      entityType: 'invoice',
      entityId: invoice.id,
      newValue: {
        number: invoice.number,
        bookingId,
        totalPaise: invoice.totalPaise,
      },
    });
    return invoice;
  }

  /** Paid (captured) amounts less processed refunds. */
  async netPaid(db: Tx, bookingId: string): Promise<number> {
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
        and(eq(refunds.bookingId, bookingId), eq(refunds.status, 'processed')),
      );
    return (paid ?? 0) - (refunded ?? 0);
  }
}
