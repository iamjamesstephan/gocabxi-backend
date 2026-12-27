import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, inArray, lt, type SQL } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import {
  bookings,
  invoices,
  vendorEarnings,
  vendors,
  vendorSettlements,
  type VendorEarning,
  type VendorSettlement,
} from '../database/schema.js';
import { VendorsService } from '../vendors/vendors.service.js';
import { releaseOnHold } from './earnings.js';
import { newSettlementReference } from './payout-math.js';

type Tx = PgAsyncDatabase<any, any>;

export const EARNING_STATUSES = [
  'pending',
  'on_hold',
  'in_settlement',
  'settled',
] as const;
export const SETTLEMENT_STATUSES = [
  'draft',
  'approved',
  'paid',
  'cancelled',
] as const;

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

/** Account number reduced to its last 4 digits. */
function maskedBank(bank: unknown) {
  if (!bank || typeof bank !== 'object') return null;
  const b = bank as Record<string, unknown>;
  const acc = typeof b.accountNumber === 'string' ? b.accountNumber : '';
  return { ...b, accountNumber: acc ? `XXXX${acc.slice(-4)}` : null };
}

/**
 * Vendor payouts (SRS §19 vendor_settlements, VEN-010). Each invoiced trip
 * leaves a vendor earning; Finance collects a vendor's pending earnings into a
 * settlement, a second person approves it, and it is marked paid with the
 * bank transfer reference, which settles the bookings.
 */
@Injectable()
export class SettlementsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly bookingsService: BookingsService,
    private readonly vendorsService: VendorsService,
  ) {}

  /** A draft with the vendor's pending earnings from invoices issued before `upTo`. */
  async create(
    input: { vendorId: string; upTo?: string; notes?: string },
    user: AuthUser,
  ) {
    const upTo = input.upTo ? new Date(input.upTo) : new Date();
    if (upTo > new Date())
      throw new BadRequestException('upTo cannot be in the future');
    const reference = await this.db.transaction(async (tx) => {
      const [vendor] = await tx
        .select()
        .from(vendors)
        .where(eq(vendors.id, input.vendorId))
        .for('update');
      if (!vendor) throw new NotFoundException('Vendor not found');

      const before = (status: 'pending' | 'on_hold') =>
        tx
          .select({ earning: vendorEarnings })
          .from(vendorEarnings)
          .innerJoin(invoices, eq(invoices.id, vendorEarnings.invoiceId))
          .where(
            and(
              eq(vendorEarnings.vendorId, vendor.id),
              eq(vendorEarnings.status, status),
              lt(invoices.issuedAt, upTo),
            ),
          )
          .for('update', { of: vendorEarnings });
      // Earnings waiting for commercial terms: work them out now if there are terms.
      for (const { earning } of await before('on_hold'))
        await releaseOnHold(tx, earning);
      const rows = (await before('pending')).map((r) => r.earning);
      if (rows.length === 0)
        throw new ConflictException('Nothing to settle for this vendor');

      let settlement: VendorSettlement | undefined;
      for (let attempt = 0; !settlement && attempt < 5; attempt++) {
        [settlement] = await tx
          .insert(vendorSettlements)
          .values({
            reference: newSettlementReference(),
            vendorId: vendor.id,
            upTo,
            earningsCount: rows.length,
            payoutPaise: rows.reduce((s, e) => s + e.payoutPaise, 0),
            bank: vendor.bank,
            createdBy: user.id,
            notes: input.notes ?? null,
          })
          .onConflictDoNothing({ target: vendorSettlements.reference })
          .returning();
      }
      if (!settlement) throw new ConflictException('Try again');
      await tx
        .update(vendorEarnings)
        .set({ status: 'in_settlement', settlementId: settlement.id })
        .where(
          inArray(
            vendorEarnings.id,
            rows.map((e) => e.id),
          ),
        );
      await recordAudit(tx, {
        action: 'settlements.create',
        module: 'settlements',
        actor: actorOf(user),
        entityType: 'vendor_settlement',
        entityId: settlement.id,
        newValue: {
          reference: settlement.reference,
          vendorId: vendor.id,
          payoutPaise: settlement.payoutPaise,
          earnings: rows.length,
        },
      });
      return settlement.reference;
    });
    return this.get(reference);
  }

  /** Approval by someone other than its creator (maker-checker). */
  async approve(reference: string, user: AuthUser) {
    await this.transition(reference, user, ['draft'], async (tx, s) => {
      if (s.createdBy === user.id) {
        throw new ForbiddenException(
          'Someone other than its creator must approve a settlement',
        );
      }
      await tx
        .update(vendorSettlements)
        .set({
          status: 'approved',
          approvedBy: user.id,
          approvedAt: new Date(),
        })
        .where(eq(vendorSettlements.id, s.id));
      return {
        action: 'settlements.approve',
        newValue: { status: 'approved' },
      };
    });
    return this.get(reference);
  }

  /** After the bank transfer: records its reference and settles the bookings. */
  async markPaid(
    reference: string,
    input: { paymentReference: string; paidAt?: string },
    user: AuthUser,
  ) {
    const utr = input.paymentReference?.trim();
    if (!utr)
      throw new BadRequestException('The bank transfer reference is required');
    const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();
    if (paidAt > new Date())
      throw new BadRequestException('paidAt cannot be in the future');
    await this.transition(reference, user, ['approved'], async (tx, s) => {
      await tx
        .update(vendorSettlements)
        .set({ status: 'paid', paidBy: user.id, paidAt, paymentReference: utr })
        .where(eq(vendorSettlements.id, s.id));
      const settled = await tx
        .update(vendorEarnings)
        .set({ status: 'settled' })
        .where(eq(vendorEarnings.settlementId, s.id))
        .returning({ bookingId: vendorEarnings.bookingId });
      for (const { bookingId } of settled) {
        const [b] = await tx
          .select({ status: bookings.status })
          .from(bookings)
          .where(eq(bookings.id, bookingId));
        if (b.status === 'invoice_generated') {
          await this.bookingsService.move(tx, bookingId, 'settled', {
            type: 'staff',
            user,
            reason: `Vendor settlement ${s.reference}`,
          });
        }
      }
      return {
        action: 'settlements.approve',
        newValue: { status: 'paid', paymentReference: utr },
      };
    });
    return this.get(reference);
  }

  /** Before payment: the earnings go back to pending for a later settlement. */
  async cancel(reference: string, reason: string, user: AuthUser) {
    if (!reason?.trim()) throw new BadRequestException('A reason is required');
    await this.transition(
      reference,
      user,
      ['draft', 'approved'],
      async (tx, s) => {
        await tx
          .update(vendorSettlements)
          .set({ status: 'cancelled', notes: reason.trim() })
          .where(eq(vendorSettlements.id, s.id));
        await tx
          .update(vendorEarnings)
          .set({ status: 'pending', settlementId: null })
          .where(eq(vendorEarnings.settlementId, s.id));
        return {
          action: 'settlements.create',
          newValue: { status: 'cancelled' },
          reason: reason.trim(),
        };
      },
    );
    return this.get(reference);
  }

  // --- Views ------------------------------------------------------------------------

  async list(filter: { vendorId?: string; status?: string }) {
    const rows = await this.settlementsWhere(
      and(
        filter.vendorId
          ? eq(vendorSettlements.vendorId, filter.vendorId)
          : undefined,
        filter.status
          ? eq(
              vendorSettlements.status,
              filter.status as VendorSettlement['status'],
            )
          : undefined,
      ),
    );
    return rows.map((r) => this.settlementView(r.settlement, r.vendor));
  }

  async get(reference: string, vendorId?: string) {
    const [row] = await this.settlementsWhere(
      and(
        eq(vendorSettlements.reference, reference),
        vendorId ? eq(vendorSettlements.vendorId, vendorId) : undefined,
      ),
    );
    if (!row) throw new NotFoundException('Settlement not found');
    const earnings = await this.earningsWhere(
      eq(vendorEarnings.settlementId, row.settlement.id),
    );
    return {
      ...this.settlementView(row.settlement, row.vendor, !vendorId),
      earnings,
    };
  }

  async earnings(filter: { vendorId?: string; status?: string }) {
    return this.earningsWhere(
      and(
        filter.vendorId
          ? eq(vendorEarnings.vendorId, filter.vendorId)
          : undefined,
        filter.status
          ? eq(vendorEarnings.status, filter.status as VendorEarning['status'])
          : undefined,
      ),
    );
  }

  /** The vendor's own earnings with totals by status (Vendor UI earnings screen). */
  async vendorEarnings(user: AuthUser, status?: string) {
    const vendorId = this.vendorsService.vendorIdOf(user);
    const all = await this.earningsWhere(eq(vendorEarnings.vendorId, vendorId));
    const totals = Object.fromEntries(
      EARNING_STATUSES.map((s) => [
        s,
        toRupees(
          all
            .filter((e) => e.status === s)
            .reduce((t, e) => t + e.payoutPaise, 0),
        ),
      ]),
    );
    return {
      totals,
      earnings: status ? all.filter((e) => e.status === status) : all,
    };
  }

  async vendorSettlements(user: AuthUser) {
    return this.list({ vendorId: this.vendorsService.vendorIdOf(user) });
  }

  async vendorSettlement(user: AuthUser, reference: string) {
    return this.get(reference, this.vendorsService.vendorIdOf(user));
  }

  // --- Helpers ----------------------------------------------------------------------

  private async transition(
    reference: string,
    user: AuthUser,
    from: VendorSettlement['status'][],
    apply: (
      tx: Tx,
      s: VendorSettlement,
    ) => Promise<{
      action: string;
      newValue: Record<string, unknown>;
      reason?: string;
    }>,
  ) {
    await this.db.transaction(async (tx) => {
      const [s] = await tx
        .select()
        .from(vendorSettlements)
        .where(eq(vendorSettlements.reference, reference))
        .for('update');
      if (!s) throw new NotFoundException('Settlement not found');
      if (!from.includes(s.status))
        throw new ConflictException(`This settlement is ${s.status}`);
      const { action, newValue, reason } = await apply(tx, s);
      await recordAudit(tx, {
        action,
        module: 'settlements',
        actor: actorOf(user),
        entityType: 'vendor_settlement',
        entityId: s.id,
        previousValue: { status: s.status },
        newValue,
        reason,
      });
    });
  }

  private settlementsWhere(where: SQL | undefined) {
    return this.db
      .select({
        settlement: vendorSettlements,
        vendor: {
          id: vendors.id,
          code: vendors.code,
          displayName: vendors.displayName,
        },
      })
      .from(vendorSettlements)
      .innerJoin(vendors, eq(vendors.id, vendorSettlements.vendorId))
      .where(where)
      .orderBy(desc(vendorSettlements.createdAt))
      .limit(200);
  }

  private async earningsWhere(where: SQL | undefined) {
    const rows = await this.db
      .select({
        earning: vendorEarnings,
        reference: bookings.reference,
        pickupAt: bookings.pickupAt,
        invoiceNumber: invoices.number,
        settlementReference: vendorSettlements.reference,
      })
      .from(vendorEarnings)
      .innerJoin(bookings, eq(bookings.id, vendorEarnings.bookingId))
      .innerJoin(invoices, eq(invoices.id, vendorEarnings.invoiceId))
      .leftJoin(
        vendorSettlements,
        eq(vendorSettlements.id, vendorEarnings.settlementId),
      )
      .where(where)
      .orderBy(desc(vendorEarnings.createdAt))
      .limit(500);
    return rows.map((r) => ({
      id: r.earning.id,
      vendorId: r.earning.vendorId,
      bookingReference: r.reference,
      pickupAt: r.pickupAt,
      invoiceNumber: r.invoiceNumber,
      fare: toRupees(r.earning.farePaise),
      reimbursements: toRupees(r.earning.reimbursementsPaise),
      commission: toRupees(r.earning.commissionPaise),
      payout: toRupees(r.earning.payoutPaise),
      payoutPaise: r.earning.payoutPaise,
      terms: r.earning.terms,
      status: r.earning.status,
      settlementReference: r.settlementReference,
      createdAt: r.earning.createdAt,
    }));
  }

  private settlementView(
    s: VendorSettlement,
    vendor: { id: string; code: string; displayName: string },
    fullBank = false,
  ) {
    return {
      reference: s.reference,
      vendor,
      upTo: s.upTo,
      earningsCount: s.earningsCount,
      payout: toRupees(s.payoutPaise),
      bank: fullBank ? s.bank : maskedBank(s.bank),
      status: s.status,
      createdAt: s.createdAt,
      approvedAt: s.approvedAt,
      paidAt: s.paidAt,
      paymentReference: s.paymentReference,
      notes: s.notes,
    };
  }
}
