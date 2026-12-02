import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Database } from '../database/database.module.js';
import { pgErrorCode } from '../database/pg-errors.js';
import {
  cities,
  pricingRules,
  serviceTypes,
  vehicleCategories,
  type PricingRule,
} from '../database/schema.js';
import { calculateFare, type FareBreakdown } from './fare-calculator.js';
import type {
  CreatePricingRuleDto,
  FarePreviewDto,
  UpdatePricingRuleDto,
} from './pricing.dto.js';

export type PricingRuleView = PricingRule & { serviceType: string };

/** What a fare is looked up for. */
export interface FareLookup {
  serviceTypeId: string;
  vehicleCategoryId: string;
  cityId?: string | null;
  destinationCityId?: string | null;
  at: Date;
}

/** Messages for the table's CHECK constraints, answered as 400. */
const CHECK_MESSAGES: Record<string, string> = {
  pricing_rules_amounts_non_negative: 'Amounts must not be negative',
  pricing_rules_tax_rate_range: 'taxRateBp must be between 0 and 10000',
  pricing_rules_destination_needs_city: 'destinationCityId needs a cityId',
  pricing_rules_effective_order: 'effectiveUntil must be after effectiveFrom',
  pricing_rules_package_hours: 'A package rule needs packageHours',
};

const AMOUNT_FIELDS = [
  'baseFarePaise',
  'perKmPaise',
  'includedKm',
  'extraKmPaise',
  'minKmPerDay',
  'extraHourPaise',
  'driverAllowanceMode',
  'driverAllowancePaise',
  'nightChargePaise',
  'nightStart',
  'nightEnd',
  'waitingFreeMinutes',
  'waitingPerMinutePaise',
  'tollPolicy',
  'tollPaise',
  'parkingPolicy',
  'parkingPaise',
  'permitPolicy',
  'permitPaise',
  'minimumFarePaise',
  'taxRateBp',
  'isActive',
  'method',
  'vehicleCategoryId',
] as const;

@Injectable()
export class PricingService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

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
        desc(sql`${pricingRules.destinationCityId} is not null`),
        desc(sql`${pricingRules.cityId} is not null`),
        desc(pricingRules.effectiveFrom),
      )
      .limit(1);
    return rule ?? null;
  }

  async preview(
    body: FarePreviewDto,
  ): Promise<{ rule: { id: string; name: string }; fare: FareBreakdown }> {
    const serviceTypeId = await this.serviceTypeId(body.serviceType);
    const pickupAt = new Date(body.pickupAt);
    const rule = await this.findApplicableRule({
      serviceTypeId,
      vehicleCategoryId: body.vehicleCategoryId,
      cityId: body.cityId,
      destinationCityId: body.destinationCityId,
      at: pickupAt,
    });
    if (!rule)
      throw new NotFoundException('No pricing rule applies to this trip');
    const fare = calculateFare(rule, {
      distanceKm: body.distanceKm,
      pickupAt,
      days: body.days,
      hours: body.hours,
      discountPaise: body.discountPaise,
    });
    return { rule: { id: rule.id, name: rule.name }, fare };
  }

  async list(filter: {
    serviceType?: string;
    vehicleCategoryId?: string;
    cityId?: string;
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
        ),
      )
      .orderBy(
        serviceTypes.sortOrder,
        pricingRules.name,
        desc(pricingRules.effectiveFrom),
      );
    return rows.map((r) => ({ ...r.rule, serviceType: r.serviceType }));
  }

  async get(id: string): Promise<PricingRuleView> {
    const [row] = await this.db
      .select({ rule: pricingRules, serviceType: serviceTypes.key })
      .from(pricingRules)
      .innerJoin(serviceTypes, eq(serviceTypes.id, pricingRules.serviceTypeId))
      .where(eq(pricingRules.id, id));
    if (!row) throw new NotFoundException('Pricing rule not found');
    return { ...row.rule, serviceType: row.serviceType };
  }

  async create(
    body: CreatePricingRuleDto,
    user: AuthUser,
  ): Promise<PricingRuleView> {
    const values = {
      ...(await this.resolveReferences(body)),
      ...this.pick(body),
      name: body.name.trim(),
      method: body.method,
      vehicleCategoryId: body.vehicleCategoryId,
      cityId: body.cityId ?? null,
      destinationCityId: body.destinationCityId ?? null,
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
          actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
          entityType: 'pricing_rule',
          entityId: created.id,
          newValue: created,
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
      ...this.pick(body),
    };
    if (body.name !== undefined) set.name = body.name.trim();
    if (body.cityId !== undefined) set.cityId = body.cityId;
    if (body.destinationCityId !== undefined)
      set.destinationCityId = body.destinationCityId;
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
        const previous: Record<string, unknown> = {};
        const next: Record<string, unknown> = {};
        for (const key of Object.keys(set)) {
          const a = (before as Record<string, unknown>)[key];
          const b = (after as Record<string, unknown>)[key];
          if (JSON.stringify(a) !== JSON.stringify(b)) {
            previous[key] = a;
            next[key] = b;
          }
        }
        if (Object.keys(next).length > 0) {
          await recordAudit(tx, {
            action: 'pricing.edit',
            module: 'pricing',
            actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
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

  private pick(body: UpdatePricingRuleDto) {
    const out: Record<string, unknown> = {};
    for (const key of AMOUNT_FIELDS) {
      const value = (body as Record<string, unknown>)[key];
      if (value !== undefined && value !== null) out[key] = value;
    }
    return out;
  }

  /** Service type key → id, and checks the referenced rows exist (400 otherwise). */
  private async resolveReferences(body: UpdatePricingRuleDto) {
    const out: { serviceTypeId?: string } = {};
    if (body.serviceType)
      out.serviceTypeId = await this.serviceTypeId(body.serviceType);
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
      if (code === '23503')
        throw new BadRequestException('A referenced record was not found');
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
