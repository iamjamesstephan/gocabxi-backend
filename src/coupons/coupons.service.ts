import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  count,
  desc,
  eq,
  ilike,
  inArray,
  notInArray,
  or,
  sql,
  sum,
} from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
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
  cities,
  couponRedemptions,
  coupons,
  quotes,
  serviceTypes,
  users,
  vehicleCategories,
  type Coupon,
} from '../database/schema.js';
import { withDiscount } from '../pricing/fare-calculator.js';
import { fareView } from '../pricing/pricing.service.js';
import type { QuoteOption } from '../quotes/quotes.service.js';
import {
  applyCoupons,
  CODE_PATTERN,
  normalizeCode,
  randomCode,
  type AppliedCoupon,
  type CouponTerms,
} from './coupon-rules.js';

type Tx = PgAsyncDatabase<any, any>;
const MAX_CODES = 3;
const BOOKED: string[] = ['pending_payment', 'cancelled'];
const TRAVELLED = ['trip_completed', 'invoice_generated', 'settled'] as const;

/** What a coupon is checked against. */
export interface CouponContext {
  serviceTypeId: string;
  vehicleCategoryId: string;
  pickupCityId: string;
  dropCityId: string | null;
  /** Fare before discount and GST. */
  subtotalPaise: number;
}

export interface CouponInput {
  code?: string;
  name?: string;
  description?: string | null;
  discountType?: 'percent' | 'fixed';
  percent?: number;
  amount?: number;
  maxDiscount?: number | null;
  minFare?: number;
  serviceTypeIds?: string[];
  vehicleCategoryIds?: string[];
  cityIds?: string[];
  routes?: { pickupCityId: string; dropCityId: string }[];
  customerEligibility?: 'all' | 'new' | 'existing';
  usageLimit?: number | null;
  perCustomerLimit?: number | null;
  startsAt?: string;
  endsAt?: string | null;
  stackable?: boolean;
  visible?: boolean;
}

/** Coupons and promotions (SRS §25): validation, redemption, management. */
@Injectable()
export class CouponsService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // --- Customers -----------------------------------------------------------------

  /** Offers shown in the apps: active, visible and within their dates. */
  async offers() {
    const now = new Date();
    const rows = await this.db
      .select()
      .from(coupons)
      .where(
        and(
          eq(coupons.status, 'active'),
          eq(coupons.visible, true),
          sql`${coupons.startsAt} <= ${now}`,
          or(sql`${coupons.endsAt} is null`, sql`${coupons.endsAt} > ${now}`),
        ),
      )
      .orderBy(desc(coupons.createdAt));
    return rows.map((c) => ({
      code: c.code,
      name: c.name,
      description: c.description,
      discount: this.discountText(c),
      minFare: toRupees(c.minFarePaise),
      forNewCustomers: c.customerEligibility === 'new',
      endsAt: c.endsAt,
    }));
  }

  /** What the codes take off a quoted vehicle; changes nothing (MKT-005). */
  async check(
    user: AuthUser,
    input: { quoteId: string; vehicleCategoryId: string; codes: string[] },
  ) {
    const [quote] = await this.db
      .select()
      .from(quotes)
      .where(eq(quotes.id, input.quoteId));
    if (!quote) throw new NotFoundException('Quote not found');
    const option = (quote.options as QuoteOption[]).find(
      (o) => o.vehicleCategory.id === input.vehicleCategoryId,
    );
    if (!option) {
      throw new BadRequestException('That vehicle is not in this quote');
    }
    const applied = await this.resolve(
      this.db,
      user,
      {
        serviceTypeId: quote.serviceTypeId,
        vehicleCategoryId: option.vehicleCategory.id,
        pickupCityId: quote.pickupCityId,
        dropCityId: quote.dropCityId,
        subtotalPaise: option.fare.subtotalPaise,
      },
      input.codes,
    );
    const fare = withDiscount(
      option.fare,
      applied.reduce((s, c) => s + c.discountPaise, 0),
    );
    return {
      coupons: applied.map((c) => ({
        code: c.code,
        name: c.name,
        discount: toRupees(c.discountPaise),
      })),
      discount: toRupees(fare.discountPaise),
      originalTotal: toRupees(option.fare.totalPaise),
      fare: fareView(fare),
    };
  }

  /**
   * Checks the codes for this customer and trip and works out each discount,
   * in the order given. With `lock`, the coupon rows are locked so usage
   * limits hold when many people book at once.
   */
  async resolve(
    db: Tx,
    user: AuthUser,
    ctx: CouponContext,
    rawCodes: string[],
    lock = false,
  ): Promise<AppliedCoupon[]> {
    const codes = rawCodes.map(normalizeCode).filter(Boolean);
    if (codes.length === 0) return [];
    if (new Set(codes).size !== codes.length) {
      throw new BadRequestException('Use each coupon once');
    }
    if (codes.length > MAX_CODES) {
      throw new BadRequestException(
        `At most ${MAX_CODES} coupons can be used on a booking`,
      );
    }
    const query = db.select().from(coupons).where(inArray(coupons.code, codes));
    const rows = lock ? await query.for('update') : await query;
    const now = new Date();
    const list: Coupon[] = [];
    for (const code of codes) {
      const c = rows.find((r) => r.code === code);
      if (!c || c.status === 'archived') {
        throw new BadRequestException(`${code} is not a valid coupon code`);
      }
      if (c.status === 'paused') {
        throw new BadRequestException(`${code} is not available right now`);
      }
      if (c.startsAt > now) {
        throw new BadRequestException(`${code} is not active yet`);
      }
      if (c.endsAt && c.endsAt <= now) {
        throw new BadRequestException(`${code} has expired`);
      }
      list.push(c);
    }
    if (list.length > 1 && list.some((c) => !c.stackable)) {
      throw new BadRequestException('These coupons cannot be combined');
    }

    for (const c of list) {
      const has = (ids: unknown, id: string | null) =>
        (ids as string[]).length === 0 ||
        (!!id && (ids as string[]).includes(id));
      const routes = c.routes as { pickupCityId: string; dropCityId: string }[];
      const onRoute =
        routes.length === 0 ||
        routes.some(
          (r) =>
            r.pickupCityId === ctx.pickupCityId &&
            r.dropCityId === ctx.dropCityId,
        );
      if (
        !has(c.serviceTypeIds, ctx.serviceTypeId) ||
        !has(c.vehicleCategoryIds, ctx.vehicleCategoryId) ||
        !has(c.cityIds, ctx.pickupCityId) ||
        !onRoute
      ) {
        throw new BadRequestException(
          `${c.code} is not valid for this booking`,
        );
      }
      if (ctx.subtotalPaise < c.minFarePaise) {
        throw new BadRequestException(
          `${c.code} needs a fare of at least ₹${toRupees(c.minFarePaise)}`,
        );
      }
      if (c.customerEligibility !== 'all') {
        const statuses =
          c.customerEligibility === 'new'
            ? notInArray(bookings.status, BOOKED as never[])
            : inArray(bookings.status, [...TRAVELLED]);
        const [{ n }] = await db
          .select({ n: count() })
          .from(bookings)
          .where(and(eq(bookings.customerUserId, user.id), statuses));
        if (c.customerEligibility === 'new' && n > 0) {
          throw new BadRequestException(`${c.code} is for first bookings only`);
        }
        if (c.customerEligibility === 'existing' && n === 0) {
          throw new BadRequestException(
            `${c.code} is for customers who have travelled with us`,
          );
        }
      }
      const [{ total, mine }] = await db
        .select({
          total: count(),
          mine: sql<number>`count(*) filter (where ${couponRedemptions.customerUserId} = ${user.id})`.mapWith(
            Number,
          ),
        })
        .from(couponRedemptions)
        .where(
          and(
            eq(couponRedemptions.couponId, c.id),
            eq(couponRedemptions.status, 'applied'),
          ),
        );
      if (c.usageLimit !== null && total >= c.usageLimit) {
        throw new BadRequestException(`${c.code} has been fully used`);
      }
      if (c.perCustomerLimit !== null && mine >= c.perCustomerLimit) {
        throw new BadRequestException(`You have already used ${c.code}`);
      }
    }
    return applyCoupons(list.map(termsOf), ctx.subtotalPaise).coupons;
  }

  /** Records the uses with the booking (MKT-007). */
  async redeem(
    tx: Tx,
    bookingId: string,
    customerUserId: string,
    applied: AppliedCoupon[],
  ) {
    if (applied.length === 0) return;
    await tx.insert(couponRedemptions).values(
      applied.map((c) => ({
        couponId: c.id,
        bookingId,
        customerUserId,
        discountPaise: c.discountPaise,
      })),
    );
  }

  /** A cancelled booking gives its coupon uses back. */
  async release(tx: Tx, bookingId: string) {
    await tx
      .update(couponRedemptions)
      .set({ status: 'released', releasedAt: new Date() })
      .where(
        and(
          eq(couponRedemptions.bookingId, bookingId),
          eq(couponRedemptions.status, 'applied'),
        ),
      );
  }

  /** After a reschedule re-prices the fare: the discounts given now. */
  async updateDiscounts(tx: Tx, bookingId: string, applied: AppliedCoupon[]) {
    for (const c of applied) {
      await tx
        .update(couponRedemptions)
        .set({ discountPaise: c.discountPaise })
        .where(
          and(
            eq(couponRedemptions.bookingId, bookingId),
            eq(couponRedemptions.couponId, c.id),
          ),
        );
    }
  }

  // --- Marketing (MKT-001 to MKT-004, MKT-006) -------------------------------------

  async list(filter: { status?: string; q?: string }) {
    const rows = await this.db
      .select()
      .from(coupons)
      .where(
        and(
          filter.status ? eq(coupons.status, filter.status) : undefined,
          filter.q
            ? or(
                ilike(coupons.code, `%${filter.q}%`),
                ilike(coupons.name, `%${filter.q}%`),
              )
            : undefined,
        ),
      )
      .orderBy(desc(coupons.createdAt));
    const stats = await this.stats(rows.map((r) => r.id));
    return rows.map((c) => this.view(c, stats.get(c.id)));
  }

  async get(id: string) {
    const c = await this.find(this.db, id);
    return this.view(c, (await this.stats([id])).get(id));
  }

  async redemptions(id: string) {
    await this.find(this.db, id);
    const rows = await this.db
      .select({
        r: couponRedemptions,
        reference: bookings.reference,
        status: bookings.status,
        customer: users.fullName,
        mobile: users.mobile,
      })
      .from(couponRedemptions)
      .innerJoin(bookings, eq(bookings.id, couponRedemptions.bookingId))
      .innerJoin(users, eq(users.id, couponRedemptions.customerUserId))
      .where(eq(couponRedemptions.couponId, id))
      .orderBy(desc(couponRedemptions.createdAt))
      .limit(500);
    return rows.map((x) => ({
      reference: x.reference,
      bookingStatus: x.status,
      customer: x.customer,
      mobile: x.mobile,
      discount: toRupees(x.r.discountPaise),
      status: x.r.status,
      at: x.r.createdAt,
      releasedAt: x.r.releasedAt,
    }));
  }

  async create(input: CouponInput, user: AuthUser) {
    const values = await this.values(input, null);
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = values.code ?? randomCode();
      try {
        const id = await this.db.transaction(async (tx) => {
          const [row] = await tx
            .insert(coupons)
            .values({
              ...values,
              code,
              createdBy: user.id,
            } as typeof coupons.$inferInsert)
            .returning();
          await this.audit(tx, user, 'coupons.create', row.id, null, row);
          return row.id;
        });
        return this.get(id);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (values.code) {
          throw new ConflictException(`The code ${code} is already in use`);
        }
      }
    }
    throw new ConflictException('Could not create the coupon; try again');
  }

  async update(id: string, input: CouponInput, user: AuthUser) {
    await this.db.transaction(async (tx) => {
      const before = await this.find(tx, id, true);
      if (before.status === 'archived') {
        throw new ConflictException('An archived coupon cannot be changed');
      }
      const values = await this.values(input, before);
      if (values.code && values.code !== before.code) {
        const [{ n }] = await tx
          .select({ n: count() })
          .from(couponRedemptions)
          .where(eq(couponRedemptions.couponId, id));
        if (n > 0) {
          throw new ConflictException(
            'The code cannot change once the coupon has been used',
          );
        }
      }
      try {
        const [after] = await tx
          .update(coupons)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(coupons.id, id))
          .returning();
        await this.audit(tx, user, 'coupons.edit', id, before, after);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException(
            `The code ${values.code} is already in use`,
          );
        }
        throw error;
      }
    });
    return this.get(id);
  }

  /** active ↔ paused, or archived (kept for its history; can't come back). */
  async setStatus(
    id: string,
    status: 'active' | 'paused' | 'archived',
    user: AuthUser,
  ) {
    await this.db.transaction(async (tx) => {
      const before = await this.find(tx, id, true);
      if (before.status === 'archived') {
        throw new ConflictException('This coupon is archived');
      }
      if (before.status === status) {
        throw new ConflictException(`This coupon is already ${status}`);
      }
      await tx
        .update(coupons)
        .set({ status, updatedAt: new Date() })
        .where(eq(coupons.id, id));
      await this.audit(
        tx,
        user,
        status === 'archived' ? 'coupons.delete' : 'coupons.edit',
        id,
        { status: before.status },
        { status },
      );
    });
    return this.get(id);
  }

  // ---------------------------------------------------------------------------

  private async find(db: Tx, id: string, lock = false) {
    const query = db.select().from(coupons).where(eq(coupons.id, id));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw new NotFoundException('Coupon not found');
    return row;
  }

  /** Request fields → columns, checked against each other and the master data. */
  private async values(input: CouponInput, before: Coupon | null) {
    const v: Partial<typeof coupons.$inferInsert> = {};
    if (input.code !== undefined) {
      const code = normalizeCode(input.code);
      if (!CODE_PATTERN.test(code)) {
        throw new BadRequestException(
          'code must be 3–30 letters, digits, - or _',
        );
      }
      v.code = code;
    }
    if (input.name !== undefined) v.name = input.name.trim();
    if (input.description !== undefined) {
      v.description = input.description?.trim() || null;
    }
    const type = input.discountType ?? before?.discountType;
    if (input.discountType !== undefined) v.discountType = input.discountType;
    if (input.percent !== undefined) v.percentBp = percentToBp(input.percent);
    if (input.amount !== undefined) v.amountPaise = toPaise(input.amount);
    if (input.maxDiscount !== undefined) {
      v.maxDiscountPaise =
        input.maxDiscount === null ? null : toPaise(input.maxDiscount);
    }
    if (type === 'percent') {
      const bp = v.percentBp ?? before?.percentBp;
      if (!bp || bp < 1 || bp > 10_000) {
        throw new BadRequestException(
          'percent is required for a percentage coupon (0.01 to 100)',
        );
      }
      v.amountPaise = null;
    } else if (type === 'fixed') {
      const amount = v.amountPaise ?? before?.amountPaise;
      if (!amount || amount <= 0) {
        throw new BadRequestException('amount is required for a fixed coupon');
      }
      v.percentBp = null;
      v.maxDiscountPaise = null;
    } else {
      throw new BadRequestException('discountType must be percent or fixed');
    }
    if (input.minFare !== undefined) v.minFarePaise = toPaise(input.minFare);

    if (input.serviceTypeIds !== undefined) {
      await this.mustExist(serviceTypes, input.serviceTypeIds, 'service type');
      v.serviceTypeIds = [...new Set(input.serviceTypeIds)];
    }
    if (input.vehicleCategoryIds !== undefined) {
      await this.mustExist(
        vehicleCategories,
        input.vehicleCategoryIds,
        'vehicle category',
      );
      v.vehicleCategoryIds = [...new Set(input.vehicleCategoryIds)];
    }
    if (input.cityIds !== undefined) {
      await this.mustExist(cities, input.cityIds, 'city');
      v.cityIds = [...new Set(input.cityIds)];
    }
    if (input.routes !== undefined) {
      await this.mustExist(
        cities,
        input.routes.flatMap((r) => [r.pickupCityId, r.dropCityId]),
        'city',
      );
      v.routes = input.routes.map((r) => ({
        pickupCityId: r.pickupCityId,
        dropCityId: r.dropCityId,
      }));
    }
    if (input.customerEligibility !== undefined) {
      v.customerEligibility = input.customerEligibility;
    }
    if (input.usageLimit !== undefined) v.usageLimit = input.usageLimit;
    if (input.perCustomerLimit !== undefined) {
      v.perCustomerLimit = input.perCustomerLimit;
    }
    if (input.startsAt !== undefined) v.startsAt = new Date(input.startsAt);
    if (input.endsAt !== undefined) {
      v.endsAt = input.endsAt === null ? null : new Date(input.endsAt);
    }
    if (input.stackable !== undefined) v.stackable = input.stackable;
    if (input.visible !== undefined) v.visible = input.visible;

    if (!before) {
      if (!v.name) throw new BadRequestException('name is required');
      v.startsAt ??= new Date();
    }
    const starts = v.startsAt ?? before?.startsAt;
    const ends = v.endsAt === undefined ? before?.endsAt : v.endsAt;
    if (starts && ends && ends <= starts) {
      throw new BadRequestException('endsAt must be after startsAt');
    }
    return v;
  }

  private async mustExist(
    table: typeof cities | typeof serviceTypes | typeof vehicleCategories,
    ids: string[],
    what: string,
  ) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const found = await this.db
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, unique));
    if (found.length !== unique.length) {
      throw new BadRequestException(`Unknown ${what} in the list`);
    }
  }

  private async stats(ids: string[]) {
    const out = new Map<
      string,
      {
        uses: number;
        released: number;
        discountPaise: number;
        customers: number;
      }
    >();
    if (ids.length === 0) return out;
    const rows = await this.db
      .select({
        id: couponRedemptions.couponId,
        uses: sql<number>`count(*) filter (where ${couponRedemptions.status} = 'applied')`.mapWith(
          Number,
        ),
        released:
          sql<number>`count(*) filter (where ${couponRedemptions.status} = 'released')`.mapWith(
            Number,
          ),
        discount: sum(couponRedemptions.discountPaise).mapWith(Number),
        customers:
          sql<number>`count(distinct ${couponRedemptions.customerUserId}) filter (where ${couponRedemptions.status} = 'applied')`.mapWith(
            Number,
          ),
      })
      .from(couponRedemptions)
      .where(inArray(couponRedemptions.couponId, ids))
      .groupBy(couponRedemptions.couponId);
    for (const r of rows) {
      out.set(r.id, {
        uses: r.uses,
        released: r.released,
        discountPaise: r.discount ?? 0,
        customers: r.customers,
      });
    }
    return out;
  }

  private discountText(c: Coupon) {
    return c.discountType === 'percent'
      ? `${bpToPercent(c.percentBp!)}% off${c.maxDiscountPaise !== null ? ` up to ₹${toRupees(c.maxDiscountPaise)}` : ''}`
      : `₹${toRupees(c.amountPaise!)} off`;
  }

  private view(
    c: Coupon,
    s?: {
      uses: number;
      released: number;
      discountPaise: number;
      customers: number;
    },
  ) {
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      description: c.description,
      discountType: c.discountType,
      percent: c.percentBp === null ? null : bpToPercent(c.percentBp),
      amount: c.amountPaise === null ? null : toRupees(c.amountPaise),
      maxDiscount:
        c.maxDiscountPaise === null ? null : toRupees(c.maxDiscountPaise),
      minFare: toRupees(c.minFarePaise),
      summary: this.discountText(c),
      serviceTypeIds: c.serviceTypeIds,
      vehicleCategoryIds: c.vehicleCategoryIds,
      cityIds: c.cityIds,
      routes: c.routes,
      customerEligibility: c.customerEligibility,
      usageLimit: c.usageLimit,
      perCustomerLimit: c.perCustomerLimit,
      startsAt: c.startsAt,
      endsAt: c.endsAt,
      stackable: c.stackable,
      visible: c.visible,
      status: c.status,
      usage: {
        uses: s?.uses ?? 0,
        released: s?.released ?? 0,
        customers: s?.customers ?? 0,
        discountGiven: toRupees(s?.discountPaise ?? 0),
        remaining:
          c.usageLimit === null
            ? null
            : Math.max(0, c.usageLimit - (s?.uses ?? 0)),
      },
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  private async audit(
    tx: Tx,
    user: AuthUser,
    action: 'coupons.create' | 'coupons.edit' | 'coupons.delete',
    id: string,
    before: unknown,
    after: unknown,
  ) {
    await recordAudit(tx, {
      action,
      module: 'coupons',
      actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
      entityType: 'coupon',
      entityId: id,
      previousValue: before as Record<string, unknown> | null,
      newValue: after as Record<string, unknown>,
    });
  }
}

/** The discount-deciding fields, as kept in a booking's fare snapshot. */
export const termsOf = (c: Coupon): CouponTerms => ({
  id: c.id,
  code: c.code,
  name: c.name,
  discountType: c.discountType as 'percent' | 'fixed',
  percentBp: c.percentBp,
  amountPaise: c.amountPaise,
  maxDiscountPaise: c.maxDiscountPaise,
});
