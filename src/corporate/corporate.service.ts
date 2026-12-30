import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { financialYear } from '../billing/billing-math.js';
import {
  BookingsService,
  type CorporateBooking,
} from '../bookings/bookings.service.js';
import { randomCode } from '../coupons/coupon-rules.js';
import {
  bpToPercent,
  percentToBp,
  toPaise,
  toRupees,
} from '../common/money.js';
import type { Database } from '../database/database.module.js';
import { isUniqueViolation } from '../database/pg-errors.js';
import {
  bookings,
  corporateAccounts,
  corporateMembers,
  corporateStatementItems,
  corporateStatements,
  creditNotes,
  invoices,
  quotes,
  roles,
  statementCounters,
  userRoles,
  users,
  type Booking,
  type CorporateAccount,
  type CorporateMember,
} from '../database/schema.js';
import { DispatchService } from '../dispatch/dispatch.service.js';
import { calculateFare, withDiscount } from '../pricing/fare-calculator.js';
import { fareView, PricingService } from '../pricing/pricing.service.js';
import type { QuoteOption } from '../quotes/quotes.service.js';
import { tripDays } from '../quotes/trip-days.js';
import { istToday, toCsv } from '../reports/report-period.js';
import { normalizeEmail, normalizeMobile } from '../users/contact.js';
import type { CreateBookingDto } from '../bookings/bookings.dto.js';

type Tx = PgAsyncDatabase<any, any>;

export type MemberRole = 'employee' | 'approver' | 'admin';
export const MEMBER_ROLES: readonly MemberRole[] = [
  'employee',
  'approver',
  'admin',
];
/** Who may approve bookings and who may see the whole account. */
const APPROVERS: readonly string[] = ['approver', 'admin'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export interface AccountInput {
  name?: string;
  legalName?: string;
  gstin?: string | null;
  billingAddress?: string;
  billingState?: string;
  billingEmail?: string;
  contactName?: string;
  contactMobile?: string;
  costCenters?: string[];
  costCenterRequired?: boolean;
  notes?: string | null;
}

export interface TermsInput {
  paymentTerms?: 'prepaid' | 'postpaid';
  creditLimit?: number;
  creditDays?: number;
  discountPercent?: number;
  approvalRequired?: boolean;
}

export interface MemberInput {
  mobile?: string;
  name?: string;
  email?: string;
  role?: MemberRole;
  employeeCode?: string | null;
  defaultCostCenter?: string | null;
}

export interface CorporateBookingInput extends CreateBookingDto {
  costCenter?: string;
}

export interface StatementPaymentInput {
  amount: number;
  paidOn: string;
  method: string;
  reference?: string;
}

interface StatementPayment {
  paidOn: string;
  amountPaise: number;
  method: string;
  reference: string | null;
  recordedBy: string;
  recordedAt: string;
}

/**
 * Corporate accounts (SRS §26): companies with authorised users, contract
 * rates, postpaid credit, cost centers, monthly statements and an optional
 * approval step. Operations set accounts up and can book for employees;
 * employees book on the account in the customer app (Phase 1). A company
 * self-service portal is Phase 2.
 */
@Injectable()
export class CorporateService {
  private readonly logger = new Logger(CorporateService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly bookingsService: BookingsService,
    private readonly pricing: PricingService,
    private readonly dispatch: DispatchService,
  ) {}

  // --- Accounts (Operations) -------------------------------------------------------

  async listAccounts(filter: { status?: string; q?: string }) {
    const q = filter.q?.trim();
    const rows = await this.db
      .select()
      .from(corporateAccounts)
      .where(
        and(
          filter.status
            ? eq(corporateAccounts.status, filter.status)
            : undefined,
          q
            ? or(
                ilike(corporateAccounts.name, `%${q}%`),
                ilike(corporateAccounts.legalName, `%${q}%`),
                ilike(corporateAccounts.code, `%${q.toUpperCase()}%`),
              )
            : undefined,
        ),
      )
      .orderBy(asc(corporateAccounts.name))
      .limit(500);
    return Promise.all(rows.map(async (a) => this.accountView(a, this.db)));
  }

  async getAccount(id: string) {
    const account = await this.mustExist(this.db, id);
    return {
      ...(await this.accountView(account, this.db)),
      members: await this.members(id),
    };
  }

  async createAccount(input: AccountInput, terms: TermsInput, user: AuthUser) {
    const values = this.accountValues(input, true);
    const termValues = this.termValues(terms);
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const id = await this.db.transaction(async (tx) => {
          const [row] = await tx
            .insert(corporateAccounts)
            .values({
              ...(values as typeof corporateAccounts.$inferInsert),
              ...termValues,
              code: randomCode('CRP-'),
              createdBy: user.id,
            })
            .returning();
          await this.audit(tx, user, 'corporate.create', row.id, {
            code: row.code,
            name: row.name,
            ...termValues,
          });
          return row.id;
        });
        return this.getAccount(id);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new ConflictException('Could not create the account; try again');
  }

  async updateAccount(id: string, input: AccountInput, user: AuthUser) {
    const values = this.accountValues(input, false);
    await this.db.transaction(async (tx) => {
      const before = await this.mustExist(tx, id, true);
      await tx
        .update(corporateAccounts)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(corporateAccounts.id, id));
      await this.audit(tx, user, 'corporate.edit', id, values, {
        name: before.name,
        legalName: before.legalName,
        gstin: before.gstin,
      });
    });
    return this.getAccount(id);
  }

  /** Credit terms and the contract discount (CORP-002, CORP-003). */
  async setTerms(
    id: string,
    terms: TermsInput,
    reason: string,
    user: AuthUser,
  ) {
    const values = this.termValues(terms);
    await this.db.transaction(async (tx) => {
      const before = await this.mustExist(tx, id, true);
      await tx
        .update(corporateAccounts)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(corporateAccounts.id, id));
      await this.audit(
        tx,
        user,
        'corporate.configure',
        id,
        values,
        {
          paymentTerms: before.paymentTerms,
          creditLimitPaise: before.creditLimitPaise,
          creditDays: before.creditDays,
          discountBp: before.discountBp,
          approvalRequired: before.approvalRequired,
        },
        reason,
      );
    });
    return this.getAccount(id);
  }

  /** Suspended accounts take no new bookings; existing ones go ahead. */
  async setStatus(
    id: string,
    status: 'active' | 'suspended',
    reason: string,
    user: AuthUser,
  ) {
    await this.db.transaction(async (tx) => {
      const before = await this.mustExist(tx, id, true);
      if (before.status === status)
        throw new ConflictException(`This account is already ${status}`);
      await tx
        .update(corporateAccounts)
        .set({ status, updatedAt: new Date() })
        .where(eq(corporateAccounts.id, id));
      await this.audit(
        tx,
        user,
        'corporate.status',
        id,
        { status },
        { status: before.status },
        reason,
      );
    });
    return this.getAccount(id);
  }

  // --- Authorised users (CORP-001) -------------------------------------------------

  async members(accountId: string) {
    const rows = await this.db
      .select({ member: corporateMembers, user: users })
      .from(corporateMembers)
      .innerJoin(users, eq(users.id, corporateMembers.userId))
      .where(
        and(
          eq(corporateMembers.accountId, accountId),
          eq(corporateMembers.status, 'active'),
        ),
      )
      .orderBy(asc(users.fullName));
    return rows.map((r) => this.memberView(r.member, r.user));
  }

  /**
   * Adds a person by mobile number. A new number gets a customer account, so
   * they can sign in to the customer app with an OTP and book.
   */
  async addMember(accountId: string, input: MemberInput, user: AuthUser) {
    const mobile = input.mobile ? normalizeMobile(input.mobile) : null;
    if (!mobile)
      throw new BadRequestException(
        'mobile must include the country code, e.g. +919876543210',
      );
    const role = input.role ?? 'employee';
    const memberId = await this.db.transaction(async (tx) => {
      const account = await this.mustExist(tx, accountId, true);
      const userId = await this.customerFor(tx, mobile, input, user);
      const [existing] = await tx
        .select()
        .from(corporateMembers)
        .where(
          and(
            eq(corporateMembers.accountId, account.id),
            eq(corporateMembers.userId, userId),
          ),
        );
      if (existing?.status === 'active')
        throw new ConflictException('This person is already on the account');
      const values = {
        role,
        employeeCode: input.employeeCode?.trim() || null,
        defaultCostCenter: this.costCenterOf(account, input.defaultCostCenter),
        status: 'active',
        updatedAt: new Date(),
      };
      const [row] = existing
        ? await tx
            .update(corporateMembers)
            .set(values)
            .where(eq(corporateMembers.id, existing.id))
            .returning()
        : await tx
            .insert(corporateMembers)
            .values({ ...values, accountId: account.id, userId })
            .returning();
      await this.audit(tx, user, 'corporate.member_add', account.id, {
        memberId: row.id,
        userId,
        role,
      });
      return row.id;
    });
    return this.memberById(memberId);
  }

  async updateMember(
    accountId: string,
    memberId: string,
    input: MemberInput,
    user: AuthUser,
  ) {
    await this.db.transaction(async (tx) => {
      const account = await this.mustExist(tx, accountId);
      const member = await this.mustBeMember(tx, accountId, memberId);
      const set: Partial<CorporateMember> = { updatedAt: new Date() };
      if (input.role) set.role = input.role;
      if (input.employeeCode !== undefined)
        set.employeeCode = input.employeeCode?.trim() || null;
      if (input.defaultCostCenter !== undefined)
        set.defaultCostCenter = this.costCenterOf(
          account,
          input.defaultCostCenter,
        );
      await tx
        .update(corporateMembers)
        .set(set)
        .where(eq(corporateMembers.id, member.id));
      await this.audit(tx, user, 'corporate.member_edit', accountId, {
        memberId,
        ...set,
        updatedAt: undefined,
      });
    });
    return this.memberById(memberId);
  }

  /** They can no longer book on the account; their bookings stay. */
  async removeMember(accountId: string, memberId: string, user: AuthUser) {
    await this.db.transaction(async (tx) => {
      const member = await this.mustBeMember(tx, accountId, memberId);
      await tx
        .update(corporateMembers)
        .set({ status: 'removed', updatedAt: new Date() })
        .where(eq(corporateMembers.id, member.id));
      await this.audit(tx, user, 'corporate.member_remove', accountId, {
        memberId,
        userId: member.userId,
      });
    });
    return { removed: true };
  }

  // --- Employees (customer app) ----------------------------------------------------

  /** The company accounts the user may book on. */
  async myAccounts(user: AuthUser) {
    const rows = await this.db
      .select({ account: corporateAccounts, member: corporateMembers })
      .from(corporateMembers)
      .innerJoin(
        corporateAccounts,
        eq(corporateAccounts.id, corporateMembers.accountId),
      )
      .where(
        and(
          eq(corporateMembers.userId, user.id),
          eq(corporateMembers.status, 'active'),
          eq(corporateAccounts.status, 'active'),
        ),
      )
      .orderBy(asc(corporateAccounts.name));
    return rows.map(({ account, member }) => ({
      id: account.id,
      code: account.code,
      name: account.name,
      role: member.role,
      paymentTerms: account.paymentTerms,
      approvalRequired:
        account.approvalRequired && !APPROVERS.includes(member.role),
      costCenters: account.costCenters as string[],
      costCenterRequired: account.costCenterRequired,
      defaultCostCenter: member.defaultCostCenter,
    }));
  }

  /** A quote's vehicles at the company's contract rates. */
  async contractQuote(user: AuthUser, accountId: string, quoteId: string) {
    const { account } = await this.membership(user, accountId);
    const quote = await this.quote(quoteId);
    const options = quote.options as QuoteOption[];
    const priced = await Promise.all(
      options.map(async (o) => {
        const contract = await this.contractFare(account, quote, o).catch(
          () => null,
        );
        return contract
          ? {
              vehicleCategory: o.vehicleCategory,
              publicTotal: toRupees(o.fare.totalPaise),
              fare: fareView(contract.fare),
            }
          : null;
      }),
    );
    return {
      quoteId: quote.id,
      account: { id: account.id, name: account.name },
      options: priced.filter((o) => o !== null),
    };
  }

  /** An employee books on the company account. */
  async bookAsEmployee(
    user: AuthUser,
    accountId: string,
    body: CorporateBookingInput,
    idempotencyKey?: string,
  ) {
    const { account, member } = await this.membership(user, accountId);
    const needsApproval =
      account.approvalRequired && !APPROVERS.includes(member.role);
    return this.book(user, account, member, body, idempotencyKey, {
      needsApproval,
    });
  }

  // --- Approvals (CORP-006) --------------------------------------------------------

  /** Bookings waiting for this approver (or, for staff, for anyone). */
  async approvals(user: AuthUser | null) {
    const accountIds = user ? await this.approverAccounts(user.id) : null;
    if (accountIds && accountIds.length === 0) return [];
    const rows = await this.db
      .select({
        booking: bookings,
        account: corporateAccounts.name,
        employee: users.fullName,
      })
      .from(bookings)
      .innerJoin(
        corporateAccounts,
        eq(corporateAccounts.id, bookings.corporateAccountId),
      )
      .innerJoin(users, eq(users.id, bookings.customerUserId))
      .where(
        and(
          eq(bookings.status, 'pending_approval'),
          accountIds
            ? inArray(bookings.corporateAccountId, accountIds)
            : undefined,
        ),
      )
      .orderBy(asc(bookings.pickupAt))
      .limit(500);
    return rows.map((r) => this.bookingRow(r.booking, r.account, r.employee));
  }

  /** `staff`: an Operations user (corporate.approve); else a company approver. */
  async approve(
    user: AuthUser,
    reference: string,
    staff: boolean,
    note?: string,
  ) {
    const confirmed = await this.db.transaction(async (tx) => {
      const booking = await this.pendingApproval(tx, user, reference, staff);
      if (booking.pickupAt <= new Date())
        throw new ConflictException(
          'The pickup time has passed; the booking cannot be approved',
        );
      const to = booking.postpaid ? 'confirmed' : 'pending_payment';
      await this.bookingsService.move(tx, booking.id, to, {
        type: staff ? 'staff' : 'customer',
        user,
        reason: note?.trim() || 'Approved',
      });
      await tx
        .update(bookings)
        .set({ approvedByUserId: user.id, approvedAt: new Date() })
        .where(eq(bookings.id, booking.id));
      await recordAudit(tx, {
        action: 'corporate.approve',
        module: 'corporate',
        actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
        entityType: 'booking',
        entityId: booking.id,
        newValue: { reference, status: to },
        reason: note?.trim() || undefined,
      });
      return to === 'confirmed' ? booking.id : null;
    });
    if (confirmed) await this.offer(confirmed);
    return this.bookingsService.getForStaff(reference);
  }

  async reject(
    user: AuthUser,
    reference: string,
    staff: boolean,
    reason: string,
  ) {
    await this.db.transaction(async (tx) => {
      await this.pendingApproval(tx, user, reference, staff);
    });
    await this.bookingsService.decline(reference, {
      type: staff ? 'staff' : 'customer',
      user,
      reason: `Not approved: ${reason.trim()}`,
    });
    return this.bookingsService.getForStaff(reference);
  }

  // --- Operations booking for a company (Phase 1) ----------------------------------

  /** Operations book for an employee; no company approval is needed. */
  async bookForEmployee(
    staff: AuthUser,
    accountId: string,
    memberId: string,
    body: CorporateBookingInput,
  ) {
    const account = await this.mustExist(this.db, accountId);
    const member = await this.mustBeMember(this.db, accountId, memberId);
    const [employee] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, member.userId));
    const traveller: AuthUser = {
      id: employee.id,
      fullName: employee.fullName,
      mobile: employee.mobile,
      email: employee.email,
      roles: [],
    };
    return this.book(traveller, account, member, body, undefined, {
      needsApproval: false,
      bookedBy: staff,
    });
  }

  /** An account's bookings: for Operations, and for company admins. */
  async accountBookings(
    accountId: string,
    filter: { status?: string; from?: string; to?: string },
  ) {
    const rows = await this.db
      .select({ booking: bookings, employee: users.fullName })
      .from(bookings)
      .innerJoin(users, eq(users.id, bookings.customerUserId))
      .where(
        and(
          eq(bookings.corporateAccountId, accountId),
          filter.status
            ? eq(bookings.status, filter.status as Booking['status'])
            : undefined,
          filter.from && ISO_DATE.test(filter.from)
            ? gte(bookings.pickupAt, new Date(`${filter.from}T00:00:00+05:30`))
            : undefined,
          filter.to && ISO_DATE.test(filter.to)
            ? lt(
                bookings.pickupAt,
                new Date(
                  new Date(`${filter.to}T00:00:00+05:30`).getTime() +
                    86_400_000,
                ),
              )
            : undefined,
        ),
      )
      .orderBy(desc(bookings.pickupAt))
      .limit(1000);
    return rows.map((r) => this.bookingRow(r.booking, null, r.employee));
  }

  /** Company admins: their account's bookings and statements. */
  async asCompanyAdmin(user: AuthUser, accountId: string) {
    const { member } = await this.membership(user, accountId, true);
    if (member.role !== 'admin')
      throw new ForbiddenException('Only the company admin can see this');
  }

  // --- Statements (CORP-005) -------------------------------------------------------

  /**
   * Bills a postpaid company for a period: every trip invoice issued and
   * every cancellation charged in it, not billed before.
   */
  async createStatement(
    accountId: string,
    period: { from: string; to: string },
    user: AuthUser,
  ) {
    if (!ISO_DATE.test(period.from) || !ISO_DATE.test(period.to))
      throw new BadRequestException('from and to must be dates (YYYY-MM-DD)');
    if (period.from > period.to)
      throw new BadRequestException('from must be on or before to');
    if (period.to >= istToday())
      throw new BadRequestException('A statement can only cover past days');
    const start = new Date(`${period.from}T00:00:00+05:30`);
    const end = new Date(
      new Date(`${period.to}T00:00:00+05:30`).getTime() + 86_400_000,
    );
    const id = await this.db.transaction(async (tx) => {
      const account = await this.mustExist(tx, accountId, true);
      const unbilled = sql`not exists (select 1 from ${corporateStatementItems}
        where ${corporateStatementItems.bookingId} = ${bookings.id}
          and ${corporateStatementItems.kind} in ('trip', 'cancellation'))`;
      const trips = await tx
        .select({ bookingId: bookings.id, invoice: invoices })
        .from(bookings)
        .innerJoin(invoices, eq(invoices.bookingId, bookings.id))
        .where(
          and(
            eq(bookings.corporateAccountId, account.id),
            eq(bookings.postpaid, true),
            gte(invoices.issuedAt, start),
            lt(invoices.issuedAt, end),
            unbilled,
          ),
        );
      const cancellations = await tx
        .select({
          bookingId: bookings.id,
          chargePaise: bookings.cancellationChargePaise,
        })
        .from(bookings)
        .where(
          and(
            eq(bookings.corporateAccountId, account.id),
            eq(bookings.postpaid, true),
            eq(bookings.status, 'cancelled'),
            sql`${bookings.cancellationChargePaise} > 0`,
            gte(bookings.cancelledAt, start),
            lt(bookings.cancelledAt, end),
            unbilled,
          ),
        );
      // Credit notes on the company's postpaid invoices come off (GST).
      const credits = await tx
        .select({ bookingId: creditNotes.bookingId, note: creditNotes })
        .from(creditNotes)
        .innerJoin(bookings, eq(bookings.id, creditNotes.bookingId))
        .where(
          and(
            eq(bookings.corporateAccountId, account.id),
            eq(creditNotes.settlement, 'statement'),
            gte(creditNotes.issuedAt, start),
            lt(creditNotes.issuedAt, end),
            sql`not exists (select 1 from ${corporateStatementItems}
              where ${corporateStatementItems.creditNoteId} = ${creditNotes.id})`,
          ),
        );
      if (trips.length + cancellations.length + credits.length === 0)
        throw new BadRequestException('Nothing to bill for this period');
      const items = [
        ...trips.map((t) => ({
          bookingId: t.bookingId,
          kind: 'trip',
          invoiceId: t.invoice.id,
          amountPaise: t.invoice.totalPaise,
        })),
        ...cancellations.map((c) => ({
          bookingId: c.bookingId,
          kind: 'cancellation',
          invoiceId: null,
          amountPaise: c.chargePaise ?? 0,
        })),
        ...credits.map((c) => ({
          bookingId: c.bookingId,
          kind: 'credit_note',
          invoiceId: c.note.invoiceId,
          creditNoteId: c.note.id,
          amountPaise: -c.note.totalPaise,
        })),
      ];
      const totalPaise = items.reduce((s, i) => s + i.amountPaise, 0);
      if (totalPaise < 0)
        throw new BadRequestException(
          'The credits are more than the charges; include them in a longer period',
        );
      const now = new Date();
      const fy = financialYear(now);
      const [counter] = await tx
        .insert(statementCounters)
        .values({ financialYear: fy, lastNumber: 1 })
        .onConflictDoUpdate({
          target: statementCounters.financialYear,
          set: { lastNumber: sql`${statementCounters.lastNumber} + 1` },
        })
        .returning({ n: statementCounters.lastNumber });
      const [start_, end_] = fy.split('-');
      const [statement] = await tx
        .insert(corporateStatements)
        .values({
          number: `CST/${start_.slice(2)}${end_}/${String(counter.n).padStart(4, '0')}`,
          accountId: account.id,
          periodFrom: period.from,
          periodTo: period.to,
          issuedAt: now,
          dueAt: new Date(now.getTime() + account.creditDays * 86_400_000),
          totalPaise,
          createdBy: user.id,
        })
        .returning();
      await tx
        .insert(corporateStatementItems)
        .values(items.map((i) => ({ ...i, statementId: statement.id })));
      await this.audit(tx, user, 'corporate.statement', account.id, {
        statementId: statement.id,
        number: statement.number,
        totalPaise,
        items: items.length,
      });
      return statement.id;
    });
    return this.statement(id);
  }

  async statements(accountId: string) {
    const rows = await this.db
      .select()
      .from(corporateStatements)
      .where(eq(corporateStatements.accountId, accountId))
      .orderBy(desc(corporateStatements.issuedAt));
    return rows.map((s) => this.statementHeader(s));
  }

  /** A statement with each trip and a cost-center summary. */
  async statement(id: string, accountId?: string) {
    const [s] = await this.db
      .select()
      .from(corporateStatements)
      .where(eq(corporateStatements.id, id));
    if (!s || (accountId && s.accountId !== accountId))
      throw new NotFoundException('Statement not found');
    const [account] = await this.db
      .select()
      .from(corporateAccounts)
      .where(eq(corporateAccounts.id, s.accountId));
    const rows = await this.db
      .select({
        item: corporateStatementItems,
        booking: bookings,
        employee: users.fullName,
        invoiceNumber: invoices.number,
        creditNoteNumber: creditNotes.number,
      })
      .from(corporateStatementItems)
      .innerJoin(bookings, eq(bookings.id, corporateStatementItems.bookingId))
      .innerJoin(users, eq(users.id, bookings.customerUserId))
      .leftJoin(invoices, eq(invoices.id, corporateStatementItems.invoiceId))
      .leftJoin(
        creditNotes,
        eq(creditNotes.id, corporateStatementItems.creditNoteId),
      )
      .where(eq(corporateStatementItems.statementId, id))
      .orderBy(asc(bookings.pickupAt));
    const items = rows.map((r) => ({
      reference: r.booking.reference,
      kind: r.item.kind,
      pickupAt: r.booking.pickupAt,
      pickup: (r.booking.pickup as { address?: string }).address ?? null,
      drop: (r.booking.drop as { address?: string } | null)?.address ?? null,
      employee: r.employee,
      passenger: r.booking.passengerName,
      costCenter: r.booking.costCenter,
      invoiceNumber: r.invoiceNumber,
      creditNoteNumber: r.creditNoteNumber,
      amount: toRupees(r.item.amountPaise),
    }));
    const byCostCenter = new Map<string, { trips: number; amount: number }>();
    for (const r of rows) {
      const key = r.booking.costCenter ?? '(none)';
      const entry = byCostCenter.get(key) ?? { trips: 0, amount: 0 };
      if (r.item.kind === 'trip') entry.trips += 1;
      entry.amount += r.item.amountPaise;
      byCostCenter.set(key, entry);
    }
    return {
      ...this.statementHeader(s),
      account: {
        id: account.id,
        code: account.code,
        name: account.name,
        legalName: account.legalName,
        gstin: account.gstin,
        billingAddress: account.billingAddress,
        billingEmail: account.billingEmail,
      },
      payments: (s.payments as StatementPayment[]).map((p) => ({
        paidOn: p.paidOn,
        amount: toRupees(p.amountPaise),
        method: p.method,
        reference: p.reference,
        recordedAt: p.recordedAt,
      })),
      byCostCenter: [...byCostCenter.entries()]
        .map(([costCenter, v]) => ({
          costCenter,
          trips: v.trips,
          amount: toRupees(v.amount),
        }))
        .sort((a, b) => b.amount - a.amount),
      items,
    };
  }

  async statementCsv(id: string, accountId?: string) {
    const s = await this.statement(id, accountId);
    return {
      filename: `${s.number.replaceAll('/', '-')}.csv`,
      csv: toCsv(
        s.items.map((i) => ({
          reference: i.reference,
          kind: i.kind,
          pickupAt: i.pickupAt,
          pickup: i.pickup,
          drop: i.drop,
          employee: i.employee,
          passenger: i.passenger,
          costCenter: i.costCenter,
          invoiceNumber: i.invoiceNumber,
          creditNoteNumber: i.creditNoteNumber ?? '',
          amount: i.amount,
        })),
      ),
    };
  }

  /** Finance records money received against a statement. */
  async recordPayment(
    id: string,
    input: StatementPaymentInput,
    user: AuthUser,
  ) {
    if (!ISO_DATE.test(input.paidOn))
      throw new BadRequestException('paidOn must be a date (YYYY-MM-DD)');
    const amountPaise = toPaise(input.amount);
    await this.db.transaction(async (tx) => {
      const [s] = await tx
        .select()
        .from(corporateStatements)
        .where(eq(corporateStatements.id, id))
        .for('update');
      if (!s) throw new NotFoundException('Statement not found');
      const due = s.totalPaise - s.paidPaise;
      if (due <= 0) throw new ConflictException('This statement is paid');
      if (amountPaise > due)
        throw new BadRequestException(
          `The amount is more than the ₹${toRupees(due)} due`,
        );
      const payment: StatementPayment = {
        paidOn: input.paidOn,
        amountPaise,
        method: input.method.trim(),
        reference: input.reference?.trim() || null,
        recordedBy: user.id,
        recordedAt: new Date().toISOString(),
      };
      const paidPaise = s.paidPaise + amountPaise;
      await tx
        .update(corporateStatements)
        .set({
          paidPaise,
          status: paidPaise >= s.totalPaise ? 'paid' : 'issued',
          payments: [...(s.payments as StatementPayment[]), payment],
          updatedAt: new Date(),
        })
        .where(eq(corporateStatements.id, id));
      await this.audit(tx, user, 'corporate.statement_payment', s.accountId, {
        statementId: id,
        number: s.number,
        amountPaise,
        method: payment.method,
        reference: payment.reference,
      });
    });
    return this.statement(id);
  }

  // --- Helpers ----------------------------------------------------------------------

  private async book(
    traveller: AuthUser,
    account: CorporateAccount,
    member: CorporateMember,
    body: CorporateBookingInput,
    idempotencyKey: string | undefined,
    opts: { needsApproval: boolean; bookedBy?: AuthUser },
  ) {
    if (account.status !== 'active')
      throw new ConflictException('This company account is suspended');
    const quote = await this.quote(body.quoteId);
    const option = (quote.options as QuoteOption[]).find(
      (o) => o.vehicleCategory.id === body.vehicleCategoryId,
    );
    if (!option)
      throw new BadRequestException('That vehicle is not in this quote');
    const contract = await this.contractFare(account, quote, option);
    const costCenter = this.costCenterOf(
      account,
      body.costCenter ?? member.defaultCostCenter,
    );
    if (account.costCenterRequired && !costCenter)
      throw new BadRequestException('Choose a cost center for this booking');
    const corporate: CorporateBooking = {
      accountId: account.id,
      costCenter,
      postpaid: account.paymentTerms === 'postpaid',
      needsApproval: opts.needsApproval,
      bookedBy: opts.bookedBy,
      fare: contract.fare,
      pricingRuleId: contract.pricingRuleId,
      discountBp: account.discountBp,
      check: (tx, totalPaise) => this.checkCredit(tx, account.id, totalPaise),
    };
    const result = await this.bookingsService.create(
      traveller,
      body,
      idempotencyKey,
      corporate,
    );
    if (result.created && result.booking.status === 'confirmed') {
      const [row] = await this.db
        .select({ id: bookings.id })
        .from(bookings)
        .where(eq(bookings.reference, result.booking.reference));
      await this.offer(row.id);
      return {
        ...result,
        booking: await this.bookingsService.getForStaff(
          result.booking.reference,
        ),
      };
    }
    return result;
  }

  /** The contract rate card if the company has one, less the contract discount. */
  private async contractFare(
    account: CorporateAccount,
    quote: typeof quotes.$inferSelect,
    option: QuoteOption,
  ) {
    const rule = await this.pricing.findApplicableRule({
      serviceTypeId: quote.serviceTypeId,
      vehicleCategoryId: option.vehicleCategory.id,
      cityId: quote.pickupCityId,
      destinationCityId: quote.dropCityId,
      at: quote.pickupAt,
      corporateAccountId: account.id,
    });
    if (!rule)
      throw new ConflictException(
        'This vehicle cannot be booked for that time',
      );
    const base =
      rule.id === option.pricingRuleId
        ? option.fare
        : calculateFare(await this.pricing.fareRule(rule), {
            distanceKm: quote.distanceKm,
            pickupAt: quote.pickupAt,
            days: quote.returnAt ? tripDays(quote.pickupAt, quote.returnAt) : 1,
            hours: quote.hours ?? undefined,
          });
    const fare =
      account.discountBp > 0
        ? withDiscount(
            base,
            Math.round((base.subtotalPaise * account.discountBp) / 10_000),
          )
        : base;
    return { fare, pricingRuleId: rule.id };
  }

  /**
   * Inside the booking transaction: the account is locked so two bookings
   * cannot both use the last of the credit (CORP-003).
   */
  private async checkCredit(tx: Tx, accountId: string, totalPaise: number) {
    const account = await this.mustExist(tx, accountId, true);
    if (account.status !== 'active')
      throw new ConflictException('This company account is suspended');
    if (account.paymentTerms !== 'postpaid') return;
    const owed = await this.outstanding(tx, accountId);
    const available = account.creditLimitPaise - owed;
    if (totalPaise > available)
      throw new BadRequestException(
        `This booking is more than the company's available credit (₹${toRupees(Math.max(0, available))})`,
      );
  }

  /** Unpaid statements plus postpaid bookings not billed yet (at their fare). */
  private async outstanding(db: Tx, accountId: string): Promise<number> {
    const [unbilled] = await db
      .select({
        v: sql<number>`coalesce(sum(case when ${bookings.status} = 'cancelled'
          then coalesce(${bookings.cancellationChargePaise}, 0)
          else coalesce(${invoices.totalPaise}, ${bookings.totalPaise}) end), 0)`.mapWith(
          Number,
        ),
      })
      .from(bookings)
      .leftJoin(invoices, eq(invoices.bookingId, bookings.id))
      .where(
        and(
          eq(bookings.corporateAccountId, accountId),
          eq(bookings.postpaid, true),
          sql`not exists (select 1 from ${corporateStatementItems}
            where ${corporateStatementItems.bookingId} = ${bookings.id}
              and ${corporateStatementItems.kind} in ('trip', 'cancellation'))`,
        ),
      );
    const [billed] = await db
      .select({
        v: sql<number>`coalesce(sum(${corporateStatements.totalPaise} - ${corporateStatements.paidPaise}), 0)`.mapWith(
          Number,
        ),
      })
      .from(corporateStatements)
      .where(
        and(
          eq(corporateStatements.accountId, accountId),
          eq(corporateStatements.status, 'issued'),
        ),
      );
    const [credits] = await db
      .select({
        v: sql<number>`coalesce(sum(${creditNotes.totalPaise}), 0)`.mapWith(
          Number,
        ),
      })
      .from(creditNotes)
      .innerJoin(bookings, eq(bookings.id, creditNotes.bookingId))
      .where(
        and(
          eq(bookings.corporateAccountId, accountId),
          eq(creditNotes.settlement, 'statement'),
          sql`not exists (select 1 from ${corporateStatementItems}
            where ${corporateStatementItems.creditNoteId} = ${creditNotes.id})`,
        ),
      );
    return (unbilled?.v ?? 0) + (billed?.v ?? 0) - (credits?.v ?? 0);
  }

  private async offer(bookingId: string) {
    await this.dispatch
      .autoOffer(bookingId)
      .catch((e: unknown) =>
        this.logger.error(
          `Auto-offer failed: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  private async pendingApproval(
    tx: Tx,
    user: AuthUser,
    reference: string,
    staff: boolean,
  ) {
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.reference, reference))
      .for('update');
    if (!booking?.corporateAccountId)
      throw new NotFoundException('Booking not found');
    if (!staff) {
      const [member] = await tx
        .select()
        .from(corporateMembers)
        .where(
          and(
            eq(corporateMembers.accountId, booking.corporateAccountId),
            eq(corporateMembers.userId, user.id),
            eq(corporateMembers.status, 'active'),
            inArray(corporateMembers.role, [...APPROVERS]),
          ),
        );
      if (!member) throw new NotFoundException('Booking not found');
      if (booking.customerUserId === user.id)
        throw new ForbiddenException('You cannot approve your own booking');
    }
    if (booking.status !== 'pending_approval')
      throw new ConflictException('This booking is not waiting for approval');
    return booking;
  }

  private async approverAccounts(userId: string) {
    const rows = await this.db
      .select({ id: corporateMembers.accountId })
      .from(corporateMembers)
      .where(
        and(
          eq(corporateMembers.userId, userId),
          eq(corporateMembers.status, 'active'),
          inArray(corporateMembers.role, [...APPROVERS]),
        ),
      );
    return rows.map((r) => r.id);
  }

  /** The user's active membership of an active account. */
  private async membership(
    user: AuthUser,
    accountId: string,
    allowSuspended = false,
  ) {
    const [row] = await this.db
      .select({ account: corporateAccounts, member: corporateMembers })
      .from(corporateMembers)
      .innerJoin(
        corporateAccounts,
        eq(corporateAccounts.id, corporateMembers.accountId),
      )
      .where(
        and(
          eq(corporateMembers.accountId, accountId),
          eq(corporateMembers.userId, user.id),
          eq(corporateMembers.status, 'active'),
        ),
      );
    if (!row) throw new NotFoundException('Company account not found');
    if (!allowSuspended && row.account.status !== 'active')
      throw new ConflictException('This company account is suspended');
    return row;
  }

  private async quote(id: string) {
    const [quote] = await this.db
      .select()
      .from(quotes)
      .where(eq(quotes.id, id));
    if (!quote) throw new NotFoundException('Quote not found');
    return quote;
  }

  /** A cost center from the account's list (or free text if it has none). */
  private costCenterOf(
    account: CorporateAccount,
    value: string | null | undefined,
  ): string | null {
    const v = value?.trim();
    if (!v) return null;
    const allowed = account.costCenters as string[];
    if (allowed.length && !allowed.includes(v))
      throw new BadRequestException(
        `Unknown cost center; choose one of: ${allowed.join(', ')}`,
      );
    return v;
  }

  /** The user with that mobile, or a new customer account for it. */
  private async customerFor(
    tx: Tx,
    mobile: string,
    input: MemberInput,
    by: AuthUser,
  ) {
    const [existing] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.mobile, mobile), isNull(users.deletedAt)));
    if (existing) {
      const held = await tx
        .select({ scope: roles.scope })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId))
        .where(eq(userRoles.userId, existing.id));
      if (held.some((r) => r.scope !== 'customer'))
        throw new ConflictException(
          'That mobile belongs to a staff, vendor or driver account',
        );
      return existing.id;
    }
    const name = input.name?.trim();
    if (!name)
      throw new BadRequestException('name is required for a new person');
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, 'customer'), isNull(roles.vendorId)));
    const [user] = await tx
      .insert(users)
      .values({
        fullName: name,
        mobile,
        email: input.email ? normalizeEmail(input.email) : null,
        createdBy: by.id,
      })
      .returning({ id: users.id });
    await tx.insert(userRoles).values({ userId: user.id, roleId: role.id });
    return user.id;
  }

  private async mustExist(db: Tx, id: string, lock = false) {
    const query = db
      .select()
      .from(corporateAccounts)
      .where(eq(corporateAccounts.id, id));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw new NotFoundException('Company account not found');
    return row;
  }

  private async mustBeMember(db: Tx, accountId: string, memberId: string) {
    const [row] = await db
      .select()
      .from(corporateMembers)
      .where(
        and(
          eq(corporateMembers.id, memberId),
          eq(corporateMembers.accountId, accountId),
          eq(corporateMembers.status, 'active'),
        ),
      );
    if (!row) throw new NotFoundException('Member not found');
    return row;
  }

  private async memberById(id: string) {
    const [row] = await this.db
      .select({ member: corporateMembers, user: users })
      .from(corporateMembers)
      .innerJoin(users, eq(users.id, corporateMembers.userId))
      .where(eq(corporateMembers.id, id));
    return this.memberView(row.member, row.user);
  }

  private memberView(m: CorporateMember, u: typeof users.$inferSelect) {
    return {
      id: m.id,
      userId: u.id,
      name: u.fullName,
      mobile: u.mobile,
      email: u.email,
      role: m.role,
      employeeCode: m.employeeCode,
      defaultCostCenter: m.defaultCostCenter,
    };
  }

  private accountValues(input: AccountInput, creating: boolean) {
    const out: Partial<typeof corporateAccounts.$inferInsert> = {};
    const text = (
      key: keyof AccountInput & keyof typeof out,
      label: string,
    ) => {
      const v = input[key];
      if (v === undefined) {
        if (creating) throw new BadRequestException(`${label} is required`);
        return;
      }
      const t = String(v).trim();
      if (!t) throw new BadRequestException(`${label} is required`);
      (out as Record<string, unknown>)[key] = t;
    };
    text('name', 'name');
    text('legalName', 'legalName');
    text('billingAddress', 'billingAddress');
    text('billingState', 'billingState');
    text('contactName', 'contactName');
    if (input.billingEmail !== undefined || creating) {
      const email = input.billingEmail
        ? normalizeEmail(input.billingEmail)
        : null;
      if (!email) throw new BadRequestException('billingEmail is not valid');
      out.billingEmail = email;
    }
    if (input.contactMobile !== undefined || creating) {
      const mobile = input.contactMobile
        ? normalizeMobile(input.contactMobile)
        : null;
      if (!mobile)
        throw new BadRequestException(
          'contactMobile must include the country code, e.g. +919876543210',
        );
      out.contactMobile = mobile;
    }
    if (input.gstin !== undefined) {
      const g = input.gstin?.trim().toUpperCase() || null;
      if (g && !GSTIN.test(g))
        throw new BadRequestException('gstin is not a valid GSTIN');
      out.gstin = g;
    }
    if (input.costCenters !== undefined) {
      const list = [
        ...new Set(input.costCenters.map((c) => c.trim()).filter(Boolean)),
      ];
      out.costCenters = list;
    }
    if (input.costCenterRequired !== undefined)
      out.costCenterRequired = input.costCenterRequired;
    if (input.notes !== undefined) out.notes = input.notes?.trim() || null;
    return out;
  }

  private termValues(t: TermsInput) {
    const out: Partial<typeof corporateAccounts.$inferInsert> = {};
    if (t.paymentTerms) out.paymentTerms = t.paymentTerms;
    if (t.creditLimit !== undefined)
      out.creditLimitPaise = toPaise(t.creditLimit);
    if (t.creditDays !== undefined) out.creditDays = t.creditDays;
    if (t.discountPercent !== undefined)
      out.discountBp = percentToBp(t.discountPercent);
    if (t.approvalRequired !== undefined)
      out.approvalRequired = t.approvalRequired;
    if (out.paymentTerms === 'postpaid' && t.creditLimit === undefined)
      throw new BadRequestException('creditLimit is required for postpaid');
    return out;
  }

  private async accountView(a: CorporateAccount, db: Tx) {
    const owed =
      a.paymentTerms === 'postpaid' ? await this.outstanding(db, a.id) : 0;
    return {
      id: a.id,
      code: a.code,
      name: a.name,
      legalName: a.legalName,
      gstin: a.gstin,
      billingAddress: a.billingAddress,
      billingState: a.billingState,
      billingEmail: a.billingEmail,
      contactName: a.contactName,
      contactMobile: a.contactMobile,
      status: a.status,
      terms: {
        paymentTerms: a.paymentTerms,
        creditLimit: toRupees(a.creditLimitPaise),
        creditDays: a.creditDays,
        discountPercent: bpToPercent(a.discountBp),
        approvalRequired: a.approvalRequired,
      },
      credit:
        a.paymentTerms === 'postpaid'
          ? {
              outstanding: toRupees(owed),
              available: toRupees(Math.max(0, a.creditLimitPaise - owed)),
            }
          : null,
      costCenters: a.costCenters as string[],
      costCenterRequired: a.costCenterRequired,
      notes: a.notes,
      createdAt: a.createdAt,
    };
  }

  private bookingRow(b: Booking, account: string | null, employee: string) {
    return {
      reference: b.reference,
      status: b.status,
      ...(account ? { account } : {}),
      employee,
      passenger: b.passengerName,
      pickupAt: b.pickupAt,
      pickup: (b.pickup as { address?: string }).address ?? null,
      drop: (b.drop as { address?: string } | null)?.address ?? null,
      costCenter: b.costCenter,
      total: toRupees(b.totalPaise),
      postpaid: b.postpaid,
      approvedAt: b.approvedAt,
      createdAt: b.createdAt,
    };
  }

  private statementHeader(s: typeof corporateStatements.$inferSelect) {
    const balancePaise = s.totalPaise - s.paidPaise;
    return {
      id: s.id,
      number: s.number,
      periodFrom: s.periodFrom,
      periodTo: s.periodTo,
      issuedAt: s.issuedAt,
      dueAt: s.dueAt,
      total: toRupees(s.totalPaise),
      paid: toRupees(s.paidPaise),
      balance: toRupees(balancePaise),
      status: s.status,
      overdue: balancePaise > 0 && s.dueAt < new Date(),
    };
  }

  private audit(
    tx: Tx,
    user: AuthUser,
    action: string,
    accountId: string,
    newValue: object,
    oldValue?: object,
    reason?: string,
  ) {
    return recordAudit(tx, {
      action,
      module: 'corporate',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType: 'corporate_account',
      entityId: accountId,
      newValue,
      previousValue: oldValue,
      reason,
    });
  }
}
