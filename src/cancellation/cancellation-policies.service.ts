import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { toPaise, toRupees } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import { pgErrorCode } from '../database/pg-errors.js';
import {
  cancellationPolicies,
  serviceTypes,
  type CancellationPolicy,
} from '../database/schema.js';
import {
  windowProblems,
  type CancellationTerms,
  type CancellationWindow,
} from './cancellation-charge.js';
import type {
  CancellationWindowDto,
  CreateCancellationPolicyDto,
  UpdateCancellationPolicyDto,
} from './cancellation-policies.dto.js';

type Db = PgAsyncDatabase<any, any>;

/** The policy seeded on a fresh database; Super Admin can change or replace it. */
export const DEFAULT_CANCELLATION_POLICY = {
  name: 'Standard cancellation policy',
  windows: [
    { minHoursBefore: 24, chargePercent: 0, fixedChargePaise: 0 },
    { minHoursBefore: 2, chargePercent: 25, fixedChargePaise: 0 },
    { minHoursBefore: 0, chargePercent: 50, fixedChargePaise: 0 },
  ] satisfies CancellationWindow[],
  noShowChargePercent: 100,
};

/** Adds the default policy when no policy exists at all. */
export async function seedCancellationPolicy(db: Db): Promise<void> {
  const [{ total }] = await db
    .select({ total: count() })
    .from(cancellationPolicies);
  if (total === 0) {
    await db.insert(cancellationPolicies).values(DEFAULT_CANCELLATION_POLICY);
  }
}

const sortWindows = (w: CancellationWindow[]) =>
  [...w].sort((a, b) => b.minHoursBefore - a.minHoursBefore);

/** A policy as the API shows it: fixed charges in rupees, largest window first. */
export function policyView(p: CancellationPolicy, serviceType: string | null) {
  return {
    id: p.id,
    name: p.name,
    serviceType,
    windows: sortWindows(p.windows as CancellationWindow[]).map((w) => ({
      minHoursBefore: w.minHoursBefore,
      chargePercent: w.chargePercent,
      fixedCharge: toRupees(w.fixedChargePaise),
    })),
    noShowChargePercent: p.noShowChargePercent,
    effectiveFrom: p.effectiveFrom,
    effectiveUntil: p.effectiveUntil,
    isActive: p.isActive,
    updatedAt: p.updatedAt,
  };
}

@Injectable()
export class CancellationPoliciesService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /**
   * The policy in effect at `at` for a service type: its own, else the
   * all-services default; the latest `effective_from` wins.
   */
  async findApplicable(
    serviceTypeId: string,
    at: Date,
    db: Db = this.db,
  ): Promise<(CancellationTerms & { id: string }) | null> {
    const [policy] = await db
      .select()
      .from(cancellationPolicies)
      .where(
        and(
          eq(cancellationPolicies.isActive, true),
          lte(cancellationPolicies.effectiveFrom, at),
          or(
            isNull(cancellationPolicies.effectiveUntil),
            gt(cancellationPolicies.effectiveUntil, at),
          ),
          or(
            isNull(cancellationPolicies.serviceTypeId),
            eq(cancellationPolicies.serviceTypeId, serviceTypeId),
          ),
        ),
      )
      .orderBy(
        desc(sql`${cancellationPolicies.serviceTypeId} is not null`),
        desc(cancellationPolicies.effectiveFrom),
      )
      .limit(1);
    if (!policy) return null;
    return {
      id: policy.id,
      windows: policy.windows as CancellationWindow[],
      noShowChargePercent: policy.noShowChargePercent,
    };
  }

  /** Active policies in effect now, for customers (CUS-WEB-011). */
  async listCurrent(serviceType?: string) {
    const now = new Date();
    const rows = await this.query()
      .where(
        and(
          eq(cancellationPolicies.isActive, true),
          lte(cancellationPolicies.effectiveFrom, now),
          or(
            isNull(cancellationPolicies.effectiveUntil),
            gt(cancellationPolicies.effectiveUntil, now),
          ),
          serviceType
            ? or(
                isNull(cancellationPolicies.serviceTypeId),
                eq(serviceTypes.key, serviceType),
              )
            : undefined,
        ),
      )
      .orderBy(desc(cancellationPolicies.effectiveFrom));
    return rows.map((r) => policyView(r.policy, r.serviceType));
  }

  async list() {
    const rows = await this.query().orderBy(
      asc(cancellationPolicies.name),
      desc(cancellationPolicies.effectiveFrom),
    );
    return rows.map((r) => policyView(r.policy, r.serviceType));
  }

  async get(id: string) {
    const [row] = await this.query().where(eq(cancellationPolicies.id, id));
    if (!row) throw new NotFoundException('Cancellation policy not found');
    return policyView(row.policy, row.serviceType);
  }

  async create(body: CreateCancellationPolicyDto, user: AuthUser) {
    const windows = this.windows(body.windows);
    const serviceTypeId = body.serviceType
      ? await this.serviceTypeId(body.serviceType)
      : null;
    const id = await this.write(() =>
      this.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(cancellationPolicies)
          .values({
            name: body.name.trim(),
            serviceTypeId,
            windows,
            noShowChargePercent: body.noShowChargePercent ?? 100,
            effectiveFrom: body.effectiveFrom
              ? new Date(body.effectiveFrom)
              : undefined,
            effectiveUntil: body.effectiveUntil
              ? new Date(body.effectiveUntil)
              : null,
            isActive: body.isActive ?? true,
            createdBy: user.id,
          })
          .returning();
        await recordAudit(tx, {
          action: 'master_data.create',
          module: 'master_data',
          actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
          entityType: 'cancellation_policy',
          entityId: created.id,
          newValue: policyView(created, body.serviceType ?? null),
        });
        return created.id;
      }),
    );
    return this.get(id);
  }

  async update(id: string, body: UpdateCancellationPolicyDto, user: AuthUser) {
    const set: Record<string, unknown> = {};
    if (body.name !== undefined) set.name = body.name.trim();
    if (body.windows !== undefined) set.windows = this.windows(body.windows);
    if (body.serviceType !== undefined) {
      set.serviceTypeId = body.serviceType
        ? await this.serviceTypeId(body.serviceType)
        : null;
    }
    if (body.noShowChargePercent !== undefined) {
      set.noShowChargePercent = body.noShowChargePercent;
    }
    if (body.effectiveFrom) set.effectiveFrom = new Date(body.effectiveFrom);
    if (body.effectiveUntil !== undefined) {
      set.effectiveUntil = body.effectiveUntil
        ? new Date(body.effectiveUntil)
        : null;
    }
    if (body.isActive !== undefined) set.isActive = body.isActive;

    await this.write(() =>
      this.db.transaction(async (tx) => {
        const [before] = await tx
          .select()
          .from(cancellationPolicies)
          .where(eq(cancellationPolicies.id, id))
          .for('update');
        if (!before)
          throw new NotFoundException('Cancellation policy not found');
        if (Object.keys(set).length === 0) return;
        const [after] = await tx
          .update(cancellationPolicies)
          .set(set)
          .where(eq(cancellationPolicies.id, id))
          .returning();
        const a = policyView(before, null) as Record<string, unknown>;
        const b = policyView(after, null) as Record<string, unknown>;
        const previous: Record<string, unknown> = {};
        const next: Record<string, unknown> = {};
        for (const key of Object.keys(b)) {
          if (key === 'updatedAt') continue;
          if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
            previous[key] = a[key];
            next[key] = b[key];
          }
        }
        if (before.serviceTypeId !== after.serviceTypeId) {
          previous.serviceTypeId = before.serviceTypeId;
          next.serviceTypeId = after.serviceTypeId;
        }
        if (Object.keys(next).length > 0) {
          await recordAudit(tx, {
            action: 'master_data.edit',
            module: 'master_data',
            actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
            entityType: 'cancellation_policy',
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

  /** API windows (rupees) → stored windows (paise), after validation. */
  private windows(input: CancellationWindowDto[]): CancellationWindow[] {
    const windows = input.map((w) => ({
      minHoursBefore: w.minHoursBefore,
      chargePercent: w.chargePercent,
      fixedChargePaise: toPaise(w.fixedCharge ?? 0),
    }));
    const problems = windowProblems(windows);
    if (problems.length > 0) throw new BadRequestException(problems);
    return sortWindows(windows);
  }

  private query() {
    return this.db
      .select({ policy: cancellationPolicies, serviceType: serviceTypes.key })
      .from(cancellationPolicies)
      .leftJoin(
        serviceTypes,
        eq(serviceTypes.id, cancellationPolicies.serviceTypeId),
      )
      .$dynamic();
  }

  private async serviceTypeId(key: string): Promise<string> {
    const [row] = await this.db
      .select({ id: serviceTypes.id })
      .from(serviceTypes)
      .where(eq(serviceTypes.key, key));
    if (!row) throw new BadRequestException(`Unknown service type "${key}"`);
    return row.id;
  }

  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (pgErrorCode(error) === '23514') {
        throw new BadRequestException(
          'effectiveUntil must be after effectiveFrom, and noShowChargePercent 0-100',
        );
      }
      throw error;
    }
  }
}
