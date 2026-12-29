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
  ilike,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias, type PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { UserPermissionsService } from '../access/user-permissions.service.js';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import {
  bookingOffers,
  bookings,
  driverAssignments,
  drivers,
  supportCategories,
  supportSlaPolicies,
  supportTicketMessages,
  supportTickets,
  users,
  vendors,
  type SupportTicket,
} from '../database/schema.js';
import {
  ACTIVE,
  addMinutes,
  newTicketNumber,
  raisePriority,
  REOPENED_BY_REPLY,
  type Priority,
  type TicketStatus,
} from './support-rules.js';

type Tx = PgAsyncDatabase<any, any>;
type RaisedVia = 'customer' | 'vendor' | 'driver' | 'staff';

const SWEEP_INTERVAL_MS = 5 * 60_000;

const assignee = alias(users, 'assignee');

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

/** How the signed-in person reaches support (their app decides the context). */
function raiserOf(user: AuthUser): { via: RaisedVia; vendorId: string | null } {
  const vendorRole = user.roles.find((r) => r.scope === 'vendor' && r.vendorId);
  if (vendorRole) return { via: 'vendor', vendorId: vendorRole.vendorId };
  if (user.roles.some((r) => r.scope === 'driver'))
    return { via: 'driver', vendorId: null };
  return { via: 'customer', vendorId: null };
}

export interface CreateTicketInput {
  category: string;
  subject: string;
  description: string;
  bookingReference?: string;
  priority?: Priority;
}

/**
 * Customer support tickets (SRS §22): raised from the customer, driver or
 * vendor apps, or by staff for a customer; categories, priority, assignment
 * to a person or team, SLA deadlines with automatic escalation, internal
 * notes, and resolution with a closure reason.
 */
@Injectable()
export class SupportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Support');
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService,
    private readonly userPermissions: UserPermissionsService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('SUPPORT_SWEEP_ENABLED', 'true') === 'false')
      return;
    this.timer = setInterval(() => {
      this.escalateOverdue().catch((e: unknown) =>
        this.logger.error(
          `Escalation sweep failed: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    }, SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // --- Raising and replying (customers, drivers, vendors) ------------------------

  async categories() {
    return this.db
      .select({ key: supportCategories.key, name: supportCategories.name })
      .from(supportCategories)
      .where(eq(supportCategories.isActive, true))
      .orderBy(asc(supportCategories.sortOrder), asc(supportCategories.name));
  }

  /** SUP-001/002: from the app, optionally about one of the person's bookings. */
  /**
   * A ticket from the customer, driver or vendor app. `opts.priority` is for
   * the platform's own tickets (e.g. a low rating); the apps can't set it.
   */
  async raise(
    user: AuthUser,
    input: CreateTicketInput,
    opts: { priority?: Priority } = {},
  ) {
    const { via, vendorId } = raiserOf(user);
    const number = await this.db.transaction(async (tx) => {
      const bookingId = input.bookingReference
        ? await this.bookingFor(tx, user, via, vendorId, input.bookingReference)
        : null;
      const ticket = await this.insertTicket(tx, {
        raisedByUserId: user.id,
        raisedVia: via,
        vendorId:
          vendorId ??
          (bookingId ? await this.vendorOfBooking(tx, bookingId) : null),
        bookingId,
        category: input.category,
        priority: opts.priority ?? 'medium', // otherwise staff set it
        subject: input.subject,
        createdBy: user.id,
      });
      await this.addMessage(
        tx,
        ticket.id,
        user.id,
        via,
        input.description,
        false,
      );
      return ticket.number;
    });
    return this.raiserView(user, number);
  }

  async mine(user: AuthUser, status?: string) {
    const { via, vendorId } = raiserOf(user);
    // A vendor's users see every ticket their vendor raised.
    const whose =
      via === 'vendor'
        ? and(
            eq(supportTickets.vendorId, vendorId!),
            eq(supportTickets.raisedVia, 'vendor'),
          )
        : eq(supportTickets.raisedByUserId, user.id);
    const rows = await this.ticketsWhere(
      and(
        whose,
        status ? eq(supportTickets.status, status as TicketStatus) : undefined,
      ),
    );
    return rows.map((r) => this.raiserSummary(r));
  }

  async raiserView(user: AuthUser, number: string) {
    const row = await this.ownTicket(user, number);
    const messages = await this.db
      .select({ m: supportTicketMessages })
      .from(supportTicketMessages)
      .where(
        and(
          eq(supportTicketMessages.ticketId, row.ticket.id),
          eq(supportTicketMessages.internal, false),
        ),
      )
      .orderBy(asc(supportTicketMessages.createdAt));
    return {
      ...this.raiserSummary(row),
      resolution: row.ticket.resolution,
      messages: messages.map(({ m }) => ({
        from:
          m.authorUserId === user.id
            ? 'you'
            : m.authorType === 'system'
              ? 'system'
              : m.authorType === 'staff'
                ? 'support'
                : m.authorType,
        body: m.body,
        createdAt: m.createdAt,
      })),
    };
  }

  /** The raiser replies; a resolved or waiting ticket goes back to support. */
  async reply(user: AuthUser, number: string, body: string) {
    const row = await this.ownTicket(user, number);
    await this.db.transaction(async (tx) => {
      const t = await this.lock(tx, row.ticket.id);
      if (t.status === 'closed')
        throw new ConflictException('This ticket is closed; raise a new one');
      await this.addMessage(tx, t.id, user.id, raiserOf(user).via, body, false);
      if (REOPENED_BY_REPLY.includes(t.status)) {
        await tx
          .update(supportTickets)
          .set({ status: 'in_progress', resolvedAt: null })
          .where(eq(supportTickets.id, t.id));
      }
    });
    return this.raiserView(user, number);
  }

  /** The raiser confirms a resolved ticket is done. */
  async confirmResolved(user: AuthUser, number: string) {
    const row = await this.ownTicket(user, number);
    await this.db.transaction(async (tx) => {
      const t = await this.lock(tx, row.ticket.id);
      if (t.status !== 'resolved')
        throw new ConflictException('Only a resolved ticket can be closed');
      await tx
        .update(supportTickets)
        .set({
          status: 'closed',
          closedAt: new Date(),
          closureReason: 'resolved',
        })
        .where(eq(supportTickets.id, t.id));
      await this.addMessage(
        tx,
        t.id,
        user.id,
        'system',
        'Closed: confirmed resolved',
        false,
      );
    });
    return this.raiserView(user, number);
  }

  // --- Staff ----------------------------------------------------------------------

  /** Staff raise a ticket for a customer (by booking or mobile), e.g. after a call. */
  async createForCustomer(
    staff: AuthUser,
    input: CreateTicketInput & { customerMobile?: string },
  ) {
    const number = await this.db.transaction(async (tx) => {
      let customerId: string | undefined;
      let bookingId: string | null = null;
      if (input.bookingReference) {
        const [b] = await tx
          .select({ id: bookings.id, customerUserId: bookings.customerUserId })
          .from(bookings)
          .where(eq(bookings.reference, input.bookingReference));
        if (!b) throw new NotFoundException('Booking not found');
        bookingId = b.id;
        customerId = b.customerUserId;
      }
      if (input.customerMobile) {
        const [u] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.mobile, input.customerMobile));
        if (!u) throw new NotFoundException('No account with that mobile');
        if (customerId && customerId !== u.id) {
          throw new BadRequestException(
            'That booking belongs to another customer',
          );
        }
        customerId = u.id;
      }
      if (!customerId)
        throw new BadRequestException(
          'Give a bookingReference or customerMobile',
        );
      const ticket = await this.insertTicket(tx, {
        raisedByUserId: customerId,
        raisedVia: 'staff',
        vendorId: bookingId ? await this.vendorOfBooking(tx, bookingId) : null,
        bookingId,
        category: input.category,
        priority: input.priority ?? 'medium',
        subject: input.subject,
        createdBy: staff.id,
      });
      await this.addMessage(
        tx,
        ticket.id,
        staff.id,
        'staff',
        input.description,
        true,
      );
      await this.audit(tx, staff, 'support.create', ticket, null, {
        number: ticket.number,
      });
      return ticket.number;
    });
    return this.staffView(number);
  }

  async list(filter: {
    status?: string[];
    priority?: string;
    category?: string;
    team?: string;
    assignee?: string;
    breached?: boolean;
    escalated?: boolean;
    bookingReference?: string;
    mobile?: string;
    q?: string;
    viewerId: string;
  }) {
    const now = new Date();
    const where = and(
      filter.status?.length
        ? inArray(supportTickets.status, filter.status as TicketStatus[])
        : undefined,
      filter.priority
        ? eq(supportTickets.priority, filter.priority as Priority)
        : undefined,
      filter.category ? eq(supportCategories.key, filter.category) : undefined,
      filter.team ? eq(supportTickets.team, filter.team) : undefined,
      filter.assignee === 'me'
        ? eq(supportTickets.assignedToUserId, filter.viewerId)
        : filter.assignee === 'unassigned'
          ? isNull(supportTickets.assignedToUserId)
          : filter.assignee
            ? eq(supportTickets.assignedToUserId, filter.assignee)
            : undefined,
      filter.breached ? this.breachedWhere(now) : undefined,
      filter.escalated ? sql`${supportTickets.escalationLevel} > 0` : undefined,
      filter.bookingReference
        ? eq(bookings.reference, filter.bookingReference)
        : undefined,
      filter.mobile ? eq(users.mobile, filter.mobile) : undefined,
      filter.q
        ? or(
            ilike(supportTickets.subject, `%${filter.q}%`),
            ilike(supportTickets.number, `%${filter.q}%`),
          )
        : undefined,
    );
    const rows = await this.ticketsWhere(where);
    return rows.map((r) => this.staffSummary(r, now));
  }

  /** Dashboard counts (Super Admin UI: pending support tickets). */
  async summary() {
    const now = new Date();
    const open = notInArray(supportTickets.status, ['resolved', 'closed']);
    const [byStatus, [{ breached }], [{ unassigned }], [{ escalated }]] =
      await Promise.all([
        this.db
          .select({ status: supportTickets.status, n: count() })
          .from(supportTickets)
          .groupBy(supportTickets.status),
        this.db
          .select({ breached: count() })
          .from(supportTickets)
          .where(this.breachedWhere(now)),
        this.db
          .select({ unassigned: count() })
          .from(supportTickets)
          .where(and(open, isNull(supportTickets.assignedToUserId))),
        this.db
          .select({ escalated: count() })
          .from(supportTickets)
          .where(and(open, sql`${supportTickets.escalationLevel} > 0`)),
      ]);
    return {
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s.n])),
      breached,
      unassigned,
      escalated,
    };
  }

  async staffView(number: string) {
    const [row] = await this.ticketsWhere(eq(supportTickets.number, number));
    if (!row) throw new NotFoundException('Ticket not found');
    const messages = await this.db
      .select({ m: supportTicketMessages, name: users.fullName })
      .from(supportTicketMessages)
      .leftJoin(users, eq(users.id, supportTicketMessages.authorUserId))
      .where(eq(supportTicketMessages.ticketId, row.ticket.id))
      .orderBy(asc(supportTicketMessages.createdAt));
    return {
      ...this.staffSummary(row, new Date()),
      resolution: row.ticket.resolution,
      closureReason: row.ticket.closureReason,
      messages: messages.map(({ m, name }) => ({
        authorType: m.authorType,
        authorName: name,
        body: m.body,
        internal: m.internal,
        createdAt: m.createdAt,
      })),
    };
  }

  /** A reply to the raiser (counts as the first response), or an internal note (SUP-007). */
  async staffMessage(
    staff: AuthUser,
    number: string,
    body: string,
    internal: boolean,
  ) {
    await this.withTicket(number, async (tx, t) => {
      if (t.status === 'closed')
        throw new ConflictException('This ticket is closed; reopen it first');
      await this.addMessage(tx, t.id, staff.id, 'staff', body, internal);
      if (!internal) {
        await tx
          .update(supportTickets)
          .set({
            firstRespondedAt: t.firstRespondedAt ?? new Date(),
            status: t.status === 'open' ? 'in_progress' : t.status,
          })
          .where(eq(supportTickets.id, t.id));
      }
    });
    return this.staffView(number);
  }

  /** SUP-005: to a staff member who can work on support tickets, and/or a team. */
  async assign(
    staff: AuthUser,
    number: string,
    input: { userId?: string | null; team?: string },
  ) {
    const target = input.userId === 'me' ? staff.id : input.userId;
    if (target && !(await this.userPermissions.has(target, 'support.view'))) {
      throw new BadRequestException(
        'That person cannot work on support tickets',
      );
    }
    await this.withTicket(number, async (tx, t) => {
      if (t.status === 'closed')
        throw new ConflictException('This ticket is closed; reopen it first');
      const changes = {
        ...(target !== undefined ? { assignedToUserId: target } : {}),
        ...(input.team ? { team: input.team } : {}),
      };
      await tx
        .update(supportTickets)
        .set(changes)
        .where(eq(supportTickets.id, t.id));
      const [who] = target
        ? await tx
            .select({ name: users.fullName })
            .from(users)
            .where(eq(users.id, target))
        : [];
      await this.addMessage(
        tx,
        t.id,
        staff.id,
        'system',
        [
          target !== undefined ? `Assigned to ${who?.name ?? 'nobody'}` : null,
          input.team ? `Team: ${input.team}` : null,
        ]
          .filter(Boolean)
          .join('; '),
        true,
      );
      await this.audit(
        tx,
        staff,
        'support.assign',
        t,
        { assignedToUserId: t.assignedToUserId, team: t.team },
        changes,
      );
    });
    return this.staffView(number);
  }

  /** Priority (due dates follow, from when the ticket was raised), category or working status. */
  async update(
    staff: AuthUser,
    number: string,
    input: {
      priority?: Priority;
      category?: string;
      status?: 'in_progress' | 'waiting_on_customer';
    },
  ) {
    await this.withTicket(number, async (tx, t) => {
      if (!ACTIVE.includes(t.status)) {
        throw new ConflictException(
          `A ${t.status} ticket cannot be changed; reopen it first`,
        );
      }
      const changes: Partial<SupportTicket> = {};
      if (input.priority && input.priority !== t.priority) {
        Object.assign(
          changes,
          { priority: input.priority },
          await this.dueDates(tx, input.priority, t.createdAt),
        );
      }
      if (input.category)
        changes.categoryId = await this.categoryId(tx, input.category);
      if (input.status) changes.status = input.status;
      if (Object.keys(changes).length === 0) return;
      await tx
        .update(supportTickets)
        .set(changes)
        .where(eq(supportTickets.id, t.id));
      await this.audit(
        tx,
        staff,
        'support.edit',
        t,
        { priority: t.priority, status: t.status },
        input,
      );
    });
    return this.staffView(number);
  }

  /** SUP-008: the resolution, shown to the raiser. */
  async resolve(staff: AuthUser, number: string, resolution: string) {
    await this.withTicket(number, async (tx, t) => {
      if (!ACTIVE.includes(t.status))
        throw new ConflictException(`This ticket is ${t.status}`);
      const now = new Date();
      await tx
        .update(supportTickets)
        .set({
          status: 'resolved',
          resolution,
          resolvedAt: now,
          firstRespondedAt: t.firstRespondedAt ?? now,
        })
        .where(eq(supportTickets.id, t.id));
      await this.addMessage(
        tx,
        t.id,
        staff.id,
        'staff',
        `Resolved: ${resolution}`,
        false,
      );
      await this.audit(
        tx,
        staff,
        'support.edit',
        t,
        { status: t.status },
        { status: 'resolved' },
      );
    });
    return this.staffView(number);
  }

  /** SUP-008: closes with a reason (an unresolved ticket can be closed as a duplicate, invalid…). */
  async close(staff: AuthUser, number: string, reason: string, note?: string) {
    await this.withTicket(number, async (tx, t) => {
      if (t.status === 'closed')
        throw new ConflictException('This ticket is closed');
      if (reason === 'resolved' && t.status !== 'resolved') {
        throw new BadRequestException(
          'Resolve the ticket first, or close it with another reason',
        );
      }
      await tx
        .update(supportTickets)
        .set({ status: 'closed', closedAt: new Date(), closureReason: reason })
        .where(eq(supportTickets.id, t.id));
      await this.addMessage(
        tx,
        t.id,
        staff.id,
        'system',
        `Closed: ${reason}${note ? ` (${note})` : ''}`,
        false,
      );
      await this.audit(
        tx,
        staff,
        'support.edit',
        t,
        { status: t.status },
        { status: 'closed', closureReason: reason },
        note,
      );
    });
    return this.staffView(number);
  }

  async reopen(staff: AuthUser, number: string, reason: string) {
    await this.withTicket(number, async (tx, t) => {
      if (t.status !== 'resolved' && t.status !== 'closed') {
        throw new ConflictException(
          'Only a resolved or closed ticket can be reopened',
        );
      }
      await tx
        .update(supportTickets)
        .set({
          status: 'in_progress',
          resolvedAt: null,
          closedAt: null,
          closureReason: null,
        })
        .where(eq(supportTickets.id, t.id));
      await this.addMessage(
        tx,
        t.id,
        staff.id,
        'system',
        `Reopened: ${reason}`,
        true,
      );
      await this.audit(
        tx,
        staff,
        'support.edit',
        t,
        { status: t.status },
        { status: 'in_progress' },
        reason,
      );
    });
    return this.staffView(number);
  }

  /** SUP-009 by hand: one level up and one priority step up. */
  async escalate(staff: AuthUser, number: string, reason: string) {
    await this.withTicket(number, async (tx, t) => {
      if (!ACTIVE.includes(t.status))
        throw new ConflictException(`This ticket is ${t.status}`);
      await this.bump(
        tx,
        t,
        `Escalated by ${staff.fullName}: ${reason}`,
        staff.id,
      );
      await this.audit(
        tx,
        staff,
        'support.edit',
        t,
        { escalationLevel: t.escalationLevel },
        { escalationLevel: t.escalationLevel + 1 },
        reason,
      );
    });
    return this.staffView(number);
  }

  /**
   * SUP-009 automatically (every 5 minutes): an unanswered ticket past its
   * response deadline goes to level 1, an unresolved one past its resolution
   * deadline to level 2. Each step raises the priority once.
   */
  async escalateOverdue(now = new Date()): Promise<number> {
    let escalated = 0;
    const due = await this.db
      .select({ id: supportTickets.id })
      .from(supportTickets)
      .where(
        and(
          inArray(supportTickets.status, ACTIVE),
          or(
            and(
              isNull(supportTickets.firstRespondedAt),
              lt(supportTickets.firstResponseDueAt, now),
              eq(supportTickets.escalationLevel, 0),
            ),
            and(
              lt(supportTickets.resolutionDueAt, now),
              lt(supportTickets.escalationLevel, 2),
            ),
          ),
        ),
      )
      .limit(100);
    for (const { id } of due) {
      await this.db.transaction(async (tx) => {
        const t = await this.lock(tx, id);
        if (!ACTIVE.includes(t.status)) return;
        const level = t.resolutionDueAt < now ? 2 : t.firstRespondedAt ? 0 : 1;
        if (level <= t.escalationLevel) return;
        await this.bump(
          tx,
          t,
          level === 2
            ? 'Escalated: resolution deadline passed'
            : 'Escalated: no response within the deadline',
          null,
          level,
        );
        escalated++;
      });
    }
    if (escalated) this.logger.warn(`Escalated ${escalated} overdue ticket(s)`);
    return escalated;
  }

  // --- Configuration -----------------------------------------------------------------

  async allCategories() {
    return this.db
      .select()
      .from(supportCategories)
      .orderBy(asc(supportCategories.sortOrder));
  }

  async createCategory(
    staff: AuthUser,
    input: { key: string; name: string; sortOrder?: number },
  ) {
    const [row] = await this.db
      .insert(supportCategories)
      .values({
        key: input.key,
        name: input.name,
        sortOrder: input.sortOrder ?? 100,
      })
      .onConflictDoNothing({ target: supportCategories.key })
      .returning();
    if (!row) throw new ConflictException('A category with that key exists');
    await recordAudit(this.db, {
      action: 'support.edit',
      module: 'support',
      actor: actorOf(staff),
      entityType: 'support_category',
      entityId: row.id,
      newValue: input,
    });
    return row;
  }

  async updateCategory(
    staff: AuthUser,
    key: string,
    input: { name?: string; isActive?: boolean; sortOrder?: number },
  ) {
    const [row] = await this.db
      .update(supportCategories)
      .set(input)
      .where(eq(supportCategories.key, key))
      .returning();
    if (!row) throw new NotFoundException('Category not found');
    await recordAudit(this.db, {
      action: 'support.edit',
      module: 'support',
      actor: actorOf(staff),
      entityType: 'support_category',
      entityId: row.id,
      newValue: input,
    });
    return row;
  }

  async sla() {
    const rows = await this.db.select().from(supportSlaPolicies);
    return ['critical', 'high', 'medium', 'low'].map((p) => {
      const r = rows.find((x) => x.priority === p)!;
      return {
        priority: r.priority,
        responseMinutes: r.responseMinutes,
        resolutionMinutes: r.resolutionMinutes,
      };
    });
  }

  /** New targets apply to tickets raised from now on. */
  async updateSla(
    staff: AuthUser,
    priority: Priority,
    input: { responseMinutes: number; resolutionMinutes: number },
  ) {
    if (input.resolutionMinutes < input.responseMinutes) {
      throw new BadRequestException(
        'resolutionMinutes cannot be less than responseMinutes',
      );
    }
    await this.db
      .update(supportSlaPolicies)
      .set(input)
      .where(eq(supportSlaPolicies.priority, priority));
    await recordAudit(this.db, {
      action: 'support.edit',
      module: 'support',
      actor: actorOf(staff),
      entityType: 'support_sla',
      entityId: priority,
      newValue: { priority, ...input },
    });
    return this.sla();
  }

  // --- Helpers ----------------------------------------------------------------------

  private async insertTicket(
    tx: Tx,
    v: {
      raisedByUserId: string;
      raisedVia: RaisedVia;
      vendorId: string | null;
      bookingId: string | null;
      category: string;
      priority: Priority;
      subject: string;
      createdBy: string;
    },
  ): Promise<SupportTicket> {
    const categoryId = await this.categoryId(tx, v.category, true);
    const now = new Date();
    const due = await this.dueDates(tx, v.priority, now);
    for (let attempt = 0; attempt < 5; attempt++) {
      const [row] = await tx
        .insert(supportTickets)
        .values({
          number: newTicketNumber(),
          raisedByUserId: v.raisedByUserId,
          raisedVia: v.raisedVia,
          vendorId: v.vendorId,
          bookingId: v.bookingId,
          categoryId,
          priority: v.priority,
          subject: v.subject,
          createdBy: v.createdBy,
          // The same instant the deadlines are counted from.
          createdAt: now,
          ...due,
        })
        .onConflictDoNothing({ target: supportTickets.number })
        .returning();
      if (row) return row;
    }
    throw new ConflictException('Try again');
  }

  private async dueDates(tx: Tx, priority: Priority, from: Date) {
    const [sla] = await tx
      .select()
      .from(supportSlaPolicies)
      .where(eq(supportSlaPolicies.priority, priority));
    return {
      firstResponseDueAt: addMinutes(from, sla.responseMinutes),
      resolutionDueAt: addMinutes(from, sla.resolutionMinutes),
    };
  }

  private async categoryId(tx: Tx, key: string, activeOnly = false) {
    const [c] = await tx
      .select({
        id: supportCategories.id,
        isActive: supportCategories.isActive,
      })
      .from(supportCategories)
      .where(eq(supportCategories.key, key));
    if (!c || (activeOnly && !c.isActive))
      throw new BadRequestException('Unknown category');
    return c.id;
  }

  /** The booking, if the person may raise a ticket about it. */
  private async bookingFor(
    tx: Tx,
    user: AuthUser,
    via: RaisedVia,
    vendorId: string | null,
    reference: string,
  ) {
    const [b] = await tx
      .select({ id: bookings.id, customerUserId: bookings.customerUserId })
      .from(bookings)
      .where(eq(bookings.reference, reference));
    let allowed = false;
    if (b && via === 'customer') allowed = b.customerUserId === user.id;
    if (b && via === 'vendor') {
      const [hit] = await tx
        .select({ id: bookingOffers.id })
        .from(bookingOffers)
        .where(
          and(
            eq(bookingOffers.bookingId, b.id),
            eq(bookingOffers.vendorId, vendorId!),
          ),
        )
        .limit(1);
      allowed = !!hit;
    }
    if (b && via === 'driver') {
      const [hit] = await tx
        .select({ id: driverAssignments.id })
        .from(driverAssignments)
        .innerJoin(drivers, eq(drivers.id, driverAssignments.driverId))
        .where(
          and(
            eq(driverAssignments.bookingId, b.id),
            eq(drivers.userId, user.id),
          ),
        )
        .limit(1);
      allowed = !!hit;
    }
    if (!allowed) throw new NotFoundException('Booking not found');
    return b.id;
  }

  private async vendorOfBooking(tx: Tx, bookingId: string) {
    const [a] = await tx
      .select({ vendorId: driverAssignments.vendorId })
      .from(driverAssignments)
      .where(eq(driverAssignments.bookingId, bookingId))
      .orderBy(
        desc(driverAssignments.isActive),
        desc(driverAssignments.assignedAt),
      )
      .limit(1);
    return a?.vendorId ?? null;
  }

  private async addMessage(
    tx: Tx,
    ticketId: string,
    authorUserId: string | null,
    authorType: string,
    body: string,
    internal: boolean,
  ) {
    await tx
      .insert(supportTicketMessages)
      .values({ ticketId, authorUserId, authorType, body, internal });
    await tx
      .update(supportTickets)
      .set({ updatedAt: new Date() })
      .where(eq(supportTickets.id, ticketId));
  }

  private async bump(
    tx: Tx,
    t: SupportTicket,
    note: string,
    by: string | null,
    level = t.escalationLevel + 1,
  ) {
    await tx
      .update(supportTickets)
      .set({
        escalationLevel: level,
        escalatedAt: new Date(),
        priority: raisePriority(t.priority),
      })
      .where(eq(supportTickets.id, t.id));
    await this.addMessage(tx, t.id, by, 'system', note, true);
  }

  private async lock(tx: Tx, id: string) {
    const [t] = await tx
      .select()
      .from(supportTickets)
      .where(eq(supportTickets.id, id))
      .for('update');
    return t;
  }

  private async withTicket(
    number: string,
    fn: (tx: Tx, t: SupportTicket) => Promise<void>,
  ) {
    await this.db.transaction(async (tx) => {
      const [t] = await tx
        .select()
        .from(supportTickets)
        .where(eq(supportTickets.number, number))
        .for('update');
      if (!t) throw new NotFoundException('Ticket not found');
      await fn(tx, t);
    });
  }

  private async ownTicket(user: AuthUser, number: string) {
    const { via, vendorId } = raiserOf(user);
    const whose =
      via === 'vendor'
        ? and(
            eq(supportTickets.vendorId, vendorId!),
            eq(supportTickets.raisedVia, 'vendor'),
          )
        : eq(supportTickets.raisedByUserId, user.id);
    const [row] = await this.ticketsWhere(
      and(eq(supportTickets.number, number), whose),
    );
    if (!row) throw new NotFoundException('Ticket not found');
    return row;
  }

  private breachedWhere(now: Date) {
    return and(
      inArray(supportTickets.status, ACTIVE),
      or(
        lt(supportTickets.resolutionDueAt, now),
        and(
          isNull(supportTickets.firstRespondedAt),
          lt(supportTickets.firstResponseDueAt, now),
        ),
      ),
    );
  }

  private ticketsWhere(where: SQL | undefined) {
    return this.db
      .select({
        ticket: supportTickets,
        category: { key: supportCategories.key, name: supportCategories.name },
        bookingReference: bookings.reference,
        raisedBy: { id: users.id, name: users.fullName, mobile: users.mobile },
        assignee: { id: assignee.id, name: assignee.fullName },
        vendor: {
          id: vendors.id,
          code: vendors.code,
          displayName: vendors.displayName,
        },
      })
      .from(supportTickets)
      .innerJoin(
        supportCategories,
        eq(supportCategories.id, supportTickets.categoryId),
      )
      .innerJoin(users, eq(users.id, supportTickets.raisedByUserId))
      .leftJoin(bookings, eq(bookings.id, supportTickets.bookingId))
      .leftJoin(assignee, eq(assignee.id, supportTickets.assignedToUserId))
      .leftJoin(vendors, eq(vendors.id, supportTickets.vendorId))
      .where(where)
      .orderBy(desc(supportTickets.createdAt))
      .limit(200);
  }

  private raiserSummary(
    r: Awaited<ReturnType<SupportService['ticketsWhere']>>[number],
  ) {
    const t = r.ticket;
    return {
      number: t.number,
      subject: t.subject,
      category: r.category,
      status: t.status,
      bookingReference: r.bookingReference,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      resolvedAt: t.resolvedAt,
      closedAt: t.closedAt,
    };
  }

  private staffSummary(
    r: Awaited<ReturnType<SupportService['ticketsWhere']>>[number],
    now: Date,
  ) {
    const t = r.ticket;
    const active = ACTIVE.includes(t.status);
    return {
      ...this.raiserSummary(r),
      priority: t.priority,
      raisedVia: t.raisedVia,
      raisedBy: r.raisedBy,
      vendor: r.vendor?.id ? r.vendor : null,
      team: t.team,
      assignedTo: r.assignee?.id ? r.assignee : null,
      sla: {
        firstResponseDueAt: t.firstResponseDueAt,
        resolutionDueAt: t.resolutionDueAt,
        firstRespondedAt: t.firstRespondedAt,
        responseBreached: t.firstRespondedAt
          ? t.firstRespondedAt > t.firstResponseDueAt
          : active && now > t.firstResponseDueAt,
        resolutionBreached: t.resolvedAt
          ? t.resolvedAt > t.resolutionDueAt
          : active && now > t.resolutionDueAt,
      },
      escalationLevel: t.escalationLevel,
      escalatedAt: t.escalatedAt,
    };
  }

  private audit(
    tx: Tx,
    staff: AuthUser,
    action: string,
    t: SupportTicket,
    previousValue: Record<string, unknown> | null,
    newValue: Record<string, unknown>,
    reason?: string,
  ) {
    return recordAudit(tx, {
      action,
      module: 'support',
      actor: actorOf(staff),
      entityType: 'support_ticket',
      entityId: t.id,
      previousValue: previousValue ?? undefined,
      newValue: { number: t.number, ...newValue },
      reason,
    });
  }
}
