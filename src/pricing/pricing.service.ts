import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  bpToPercent,
  percentToBp,
  toPaise,
  toRupees,
} from '../common/money.js';
import type { Database } from '../database/database.module.js';
import { pgErrorCode } from '../database/pg-errors.js';
import {
  cities,
  pricingRules,
  serviceTypes,
  vehicleCategories,
  type PricingRule,
} from '../database/schema.js';
import {
  SettingsService,
  type PricingDefaults,
} from '../settings/settings.service.js';
import {
  calculateFare,
  type FareBreakdown,
  type FareRule,
} from './fare-calculator.js';
import {
  RUPEE_FIELDS,
  type CreatePricingRuleDto,
  type FarePreviewDto,
  type UpdatePricingRuleDto,
} from './pricing.dto.js';

const hhmm = (time: string | null) => (time ? time.slice(0, 5) : null);

/** A rule as the API shows it: amounts in rupees, GST in percent. */
export function pricingRuleView(rule: PricingRule, serviceType: string) {
  const amounts = Object.fromEntries(
    Object.entries(RUPEE_FIELDS).map(([api, column]) => [
      api,
      toRupees(rule[column]),
    ]),
  ) as Record<keyof typeof RUPEE_FIELDS, number>;
  return {
    id: rule.id,
    name: rule.name,
    serviceType,
    vehicleCategoryId: rule.vehicleCategoryId,
    corporateAccountId: rule.corporateAccountId,
    cityId: rule.cityId,
    destinationCityId: rule.destinationCityId,
    method: rule.method,
    ...amounts,
    includedKm: rule.includedKm,
    minKmPerDay: rule.minKmPerDay,
    packageHours: rule.packageHours,
    driverAllowanceMode: rule.driverAllowanceMode,
    /** null = the platform night window applies. */
    nightStart: hhmm(rule.nightStart),
    nightEnd: hhmm(rule.nightEnd),
    waitingFreeMinutes: rule.waitingFreeMinutes,
    tollPolicy: rule.tollPolicy,
    parkingPolicy: rule.parkingPolicy,
    permitPolicy: rule.permitPolicy,
    /** null = the platform GST setting applies. */
    gstRatePercent:
      rule.taxRateBp === null ? null : bpToPercent(rule.taxRateBp),
    effectiveFrom: rule.effectiveFrom,
    effectiveUntil: rule.effectiveUntil,
    isActive: rule.isActive,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
  };
}

export type PricingRuleView = ReturnType<typeof pricingRuleView>;

/** A fare breakdown as the API shows it: rupees, exact to the paisa. */
export function fareView(fare: FareBreakdown) {
  const d = fare.details;
  return {
    currency: 'INR',
    lines: fare.lines.map((l) => ({
      code: l.code,
      label: l.label,
      amount: toRupees(l.amountPaise),
    })),
    subtotal: toRupees(fare.subtotalPaise),
    discount: toRupees(fare.discountPaise),
    tax: toRupees(fare.taxPaise),
    gstRatePercent: bpToPercent(fare.taxRateBp),
    total: toRupees(fare.totalPaise),
    details: {
      method: d.method,
      billableKm: d.billableKm,
      includedKm: d.includedKm,
      extraKmRate: toRupees(d.extraKmRatePaise),
      driverAllowance: {
        mode: d.driverAllowance.mode,
        perDay: toRupees(d.driverAllowance.perDayPaise),
      },
      nightChargeApplied: d.nightChargeApplied,
      waiting: d.waiting && {
        freeMinutes: d.waiting.freeMinutes,
        perMinute: toRupees(d.waiting.perMinutePaise),
      },
      toll: d.toll,
      parking: d.parking,
      permit: d.permit,
    },
  };
}

/** Fills a rule's unset GST and night window from the platform settings. */
export function withDefaults(
  rule: PricingRule,
  defaults: PricingDefaults,
): FareRule {
  return {
    ...rule,
    taxRateBp: rule.taxRateBp ?? defaults.taxRateBp,
    nightStart: rule.nightStart ?? defaults.nightStart,
    nightEnd: rule.nightEnd ?? defaults.nightEnd,
  };
}

/** What a fare is looked up for. */
export interface FareLookup {
  serviceTypeId: string;
  vehicleCategoryId: string;
  cityId?: string | null;
  destinationCityId?: string | null;
  at: Date;
  /** A company's contract rate is preferred; otherwise the public rate. */
  corporateAccountId?: string | null;
}

/** Messages for the table's CHECK constraints, answered as 400. */
const CHECK_MESSAGES: Record<string, string> = {
  pricing_rules_amounts_non_negative: 'Amounts must not be negative',
  pricing_rules_tax_rate_range: 'gstRatePercent must be between 0 and 100',
  pricing_rules_destination_needs_city: 'destinationCityId needs a cityId',
  pricing_rules_effective_order: 'effectiveUntil must be after effectiveFrom',
  pricing_rules_package_hours: 'A package rule needs packageHours',
};

/** Fields copied as they are (no unit conversion); null is ignored. */
const PLAIN_FIELDS = [
  'includedKm',
  'minKmPerDay',
  'driverAllowanceMode',
  'waitingFreeMinutes',
  'tollPolicy',
  'parkingPolicy',
  'permitPolicy',
  'isActive',
  'method',
  'vehicleCategoryId',
] as const;

const actorOf = (user: AuthUser) => ({
  userId: user.id,
  roles: user.roles.map((r) => r.key),
});

@Injectable()
export class PricingService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The rule that prices a trip: active, in effect at `at`, for the service
   * and vehicle; the most specific wins (route, then pickup city, then the
   * all-cities default), then the latest `effective_from`.
   */
  async findApplicableRule(lookup: FareLookup): Promise<PricingRule | null> {
    const [rule] = await this.db
      .select()
      .from(pricingRules)
      .where(
        and(
          eq(pricingRules.serviceTypeId, lookup.serviceTypeId),
          eq(pricingRules.vehicleCategoryId, lookup.vehicleCategoryId),
          eq(pricingRules.isActive, true),
          lookup.corporateAccountId
            ? or(
                isNull(pricingRules.corporateAccountId),
                eq(pricingRules.corporateAccountId, lookup.corporateAccountId),
              )
            : isNull(pricingRules.corporateAccountId),
          lte(pricingRules.effectiveFrom, lookup.at),
          or(
            isNull(pricingRules.effectiveUntil),
            gt(pricingRules.effectiveUntil, lookup.at),
          ),
          lookup.cityId
            ? or(
                isNull(pricingRules.cityId),
                eq(pricingRules.cityId, lookup.cityId),
              )
            : isNull(pricingRules.cityId),
          lookup.destinationCityId
            ? or(
                isNull(pricingRules.destinationCityId),
                eq(pricingRules.destinationCityId, lookup.destinationCityId),
              )
            : isNull(pricingRules.destinationCityId),
        ),
      )
      .orderBy(
        desc(sql`${pricingRules.corporateAccountId} is not null`),
        desc(sql`${pricingRules.destinationCityId} is not null`),
        desc(sql`${pricingRules.cityId} is not null`),
        desc(pricingRules.effectiveFrom),
      )
      .limit(1);
    return rule ?? null;
  }

  /** The rule with the platform defaults filled in, ready for the calculator. */
  async fareRule(rule: PricingRule): Promise<FareRule> {
    return withDefaults(rule, await this.settings.pricingDefaults());
  }

  async preview(body: FarePreviewDto) {
    const serviceTypeId = await this.serviceTypeId(body.serviceType);
    const pickupAt = new Date(body.pickupAt);
    const rule = await this.findApplicableRule({
      serviceTypeId,
      vehicleCategoryId: body.vehicleCategoryId,
      cityId: body.cityId,
      destinationCityId: body.destinationCityId,
      at: pickupAt,
    });
    if (!rule) {
      throw new NotFoundException('No pricing rule applies to this trip');
    }
    const fare = calculateFare(await this.fareRule(rule), {
      distanceKm: body.distanceKm,
      pickupAt,
      days: body.days,
      hours: body.hours,
      discountPaise: body.discount ? toPaise(body.discount) : 0,
    });
    return { rule: { id: rule.id, name: rule.name }, fare: fareView(fare) };
  }

  async list(filter: {
    serviceType?: string;
    vehicleCategoryId?: string;
    cityId?: string;
    corporateAccountId?: string;
  }): Promise<PricingRuleView[]> {
    const rows = await this.db
      .select({ rule: pricingRules, serviceType: serviceTypes.key })
      .from(pricingRules)
      .innerJoin(serviceTypes, eq(serviceTypes.id, pricingRules.serviceTypeId))
      .where(
        and(
          filter.serviceType
            ? eq(serviceTypes.key, filter.serviceType)
            : undefined,
          filter.vehicleCategoryId
            ? eq(pricingRules.vehicleCategoryId, filter.vehicleCategoryId)
            : undefined,
          filter.cityId ? eq(pricingRules.cityId, filter.cityId) : undefined,
          filter.corporateAccountId
            ? eq(pricingRules.corporateAccountId, filter.corporateAccountId)
            : undefined,
        ),
      )
      .orderBy(
        serviceTypes.sortOrder,
        pricingRules.name,
        desc(pricingRules.effectiveFrom),
      );
    return rows.map((r) => pricingRuleView(r.rule, r.serviceType));
  }

  async get(id: string): Promise<PricingRuleView> {
    const [row] = await this.db
      .select({ rule: pricingRules, serviceType: serviceTypes.key })
      .from(pricingRules)
      .innerJoin(serviceTypes, eq(serviceTypes.id, pricingRules.serviceTypeId))
      .where(eq(pricingRules.id, id));
    if (!row) throw new NotFoundException('Pricing rule not found');
    return pricingRuleView(row.rule, row.serviceType);
  }

  async create(
    body: CreatePricingRuleDto,
    user: AuthUser,
  ): Promise<PricingRuleView> {
    const values = {
      ...(await this.resolveReferences(body)),
      ...this.toColumns(body),
      name: body.name.trim(),
      method: body.method,
      vehicleCategoryId: body.vehicleCategoryId,
      cityId: body.cityId ?? null,
      destinationCityId: body.destinationCityId ?? null,
      corporateAccountId: body.corporateAccountId ?? null,
      packageHours: body.packageHours ?? null,
      effectiveFrom: body.effectiveFrom
        ? new Date(body.effectiveFrom)
        : undefined,
      effectiveUntil: body.effectiveUntil
        ? new Date(body.effectiveUntil)
        : null,
      createdBy: user.id,
    } as typeof pricingRules.$inferInsert;

    const row = await this.write(() =>
      this.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(pricingRules)
          .values(values)
          .returning();
        await recordAudit(tx, {
          action: 'pricing.create',
          module: 'pricing',
          actor: actorOf(user),
          entityType: 'pricing_rule',
          entityId: created.id,
          newValue: pricingRuleView(created, body.serviceType),
        });
        return created;
      }),
    );
    return this.get(row.id);
  }

  /** Every change is audited with the previous values (SRS PRICE-013, OPS-004). */
  async update(
    id: string,
    body: UpdatePricingRuleDto,
    user: AuthUser,
  ): Promise<PricingRuleView> {
    const set: Record<string, unknown> = {
      ...(await this.resolveReferences(body)),
      ...this.toColumns(body),
    };
    if (body.name !== undefined) set.name = body.name.trim();
    if (body.cityId !== undefined) set.cityId = body.cityId;
    if (body.corporateAccountId !== undefined)
      set.corporateAccountId = body.corporateAccountId;
    if (body.destinationCityId !== undefined) {
      set.destinationCityId = body.destinationCityId;
    }
    if (body.packageHours !== undefined) set.packageHours = body.packageHours;
    if (body.effectiveFrom) set.effectiveFrom = new Date(body.effectiveFrom);
    if (body.effectiveUntil !== undefined) {
      set.effectiveUntil = body.effectiveUntil
        ? new Date(body.effectiveUntil)
        : null;
    }

    await this.write(() =>
      this.db.transaction(async (tx) => {
        const [before] = await tx
          .select()
          .from(pricingRules)
          .where(eq(pricingRules.id, id))
          .for('update');
        if (!before) throw new NotFoundException('Pricing rule not found');
        if (Object.keys(set).length === 0) return;
        const [after] = await tx
          .update(pricingRules)
          .set(set)
          .where(eq(pricingRules.id, id))
          .returning();

        // Audited in API terms (rupees, percent), as the admin entered them.
        const a = pricingRuleView(before, '') as Record<string, unknown>;
        const b = pricingRuleView(after, '') as Record<string, unknown>;
        const previous: Record<string, unknown> = {};
        const next: Record<string, unknown> = {};
        for (const key of Object.keys(b)) {
          if (['updatedAt', 'createdAt', 'serviceType'].includes(key)) continue;
          if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
            previous[key] = a[key];
            next[key] = b[key];
          }
        }
        if (before.serviceTypeId !== after.serviceTypeId && body.serviceType) {
          next.serviceType = body.serviceType;
        }
        if (Object.keys(next).length > 0) {
          await recordAudit(tx, {
            action: 'pricing.edit',
            module: 'pricing',
            actor: actorOf(user),
            entityType: 'pricing_rule',
            entityId: id,
            previousValue: previous,
            newValue: next,
          });
        }
      }),
    );
    return this.get(id);
  }

  // --- Helpers ---------------------------------------------------------------

  /** API body → columns: rupees to paise, percent to basis points. */
  private toColumns(body: UpdatePricingRuleDto) {
    const input = body as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of PLAIN_FIELDS) {
      if (input[key] !== undefined && input[key] !== null)
        out[key] = input[key];
    }
    for (const [api, column] of Object.entries(RUPEE_FIELDS)) {
      const rupees = input[api];
      if (typeof rupees === 'number') out[column] = toPaise(rupees);
    }
    // Nullable overrides: null (or omitted on create) = the platform setting.
    if (body.gstRatePercent !== undefined) {
      out.taxRateBp =
        body.gstRatePercent === null ? null : percentToBp(body.gstRatePercent);
    }
    if (body.nightStart !== undefined) out.nightStart = body.nightStart;
    if (body.nightEnd !== undefined) out.nightEnd = body.nightEnd;
    return out;
  }

  /** Service type key → id, and checks the referenced rows exist (400 otherwise). */
  private async resolveReferences(body: UpdatePricingRuleDto) {
    const out: { serviceTypeId?: string } = {};
    if (body.serviceType) {
      out.serviceTypeId = await this.serviceTypeId(body.serviceType);
    }
    if (body.vehicleCategoryId) {
      const [found] = await this.db
        .select({ id: vehicleCategories.id })
        .from(vehicleCategories)
        .where(eq(vehicleCategories.id, body.vehicleCategoryId));
      if (!found) throw new BadRequestException('vehicleCategoryId not found');
    }
    for (const key of ['cityId', 'destinationCityId'] as const) {
      const cityId = body[key];
      if (!cityId) continue;
      const [found] = await this.db
        .select({ id: cities.id })
        .from(cities)
        .where(eq(cities.id, cityId));
      if (!found) throw new BadRequestException(`${key} not found`);
    }
    return out;
  }

  private async serviceTypeId(key: string): Promise<string> {
    const [row] = await this.db
      .select({ id: serviceTypes.id })
      .from(serviceTypes)
      .where(eq(serviceTypes.key, key));
    if (!row) throw new BadRequestException(`Unknown service type "${key}"`);
    return row.id;
  }

  /** Maps CHECK and FK violations to 400 with a readable message. */
  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      const code = pgErrorCode(error);
      if (code === '23514') {
        const constraint = this.constraintOf(error);
        throw new BadRequestException(
          (constraint && CHECK_MESSAGES[constraint]) ?? 'Invalid pricing rule',
        );
      }
      if (code === '23503') {
        throw new BadRequestException('A referenced record was not found');
      }
      throw error;
    }
  }

  private constraintOf(error: unknown): string | undefined {
    for (let e: any = error; e; e = e.cause) {
      if (typeof e.constraint === 'string') return e.constraint;
      const match = /constraint "([^"]+)"/.exec(String(e.message ?? ''));
      if (match) return match[1];
    }
    return undefined;
  }
}
