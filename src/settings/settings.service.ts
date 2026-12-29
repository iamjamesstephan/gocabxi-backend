import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { inArray, sql } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { recordAudit } from '../audit/record-audit.js';
import type { AuthUser } from '../auth/auth-user.js';
import { bpToPercent, percentToBp } from '../common/money.js';
import type { Database } from '../database/database.module.js';
import { platformSettings } from '../database/schema.js';

/** Every setting with its default. Values are stored as JSON. */
export const SETTING_DEFAULTS = {
  /** GST on fares, basis points: 500 = 5% (cab services without input tax credit). */
  'pricing.gst_rate_bp': 500,
  /** Night charge window, IST, HH:MM; may cross midnight. */
  'pricing.night_start': '22:00',
  'pricing.night_end': '06:00',
  /** Minutes a vendor has to accept or reject a booking offer (SRS BKG-007). */
  'dispatch.vendor_response_minutes': 15,
  /** Customers can reschedule until this many hours before pickup (SRS CAN-005). */
  'bookings.reschedule_cutoff_hours': 4,
  /** How many times a customer can reschedule one booking. */
  'bookings.max_reschedules': 2,
  /** Km over the billable distance not charged as extra km (odometer variance). */
  'billing.extra_km_tolerance_km': 5,
  /** The invoicing company (GST tax invoice). Invoices wait until legal name, GSTIN and state are set. */
  'company.legal_name': '',
  'company.gstin': '',
  'company.address': '',
  'company.state': '',
  /** SAC for taxi services. */
  'company.sac': '996412',
} as const;

type SettingKey = keyof typeof SETTING_DEFAULTS;
type Values = {
  -readonly [K in SettingKey]: (typeof SETTING_DEFAULTS)[K] extends number
    ? number
    : string;
};

/** API field ↔ stored key, with conversions where the units differ. */
const FIELDS = [
  {
    field: 'gstRatePercent',
    key: 'pricing.gst_rate_bp',
    toView: (v: number) => bpToPercent(v),
    toStore: (v: number) => percentToBp(v),
  },
  { field: 'nightStart', key: 'pricing.night_start' },
  { field: 'nightEnd', key: 'pricing.night_end' },
  { field: 'vendorResponseMinutes', key: 'dispatch.vendor_response_minutes' },
  { field: 'extraKmToleranceKm', key: 'billing.extra_km_tolerance_km' },
  { field: 'rescheduleCutoffHours', key: 'bookings.reschedule_cutoff_hours' },
  { field: 'maxReschedules', key: 'bookings.max_reschedules' },
  { field: 'companyLegalName', key: 'company.legal_name' },
  { field: 'companyGstin', key: 'company.gstin' },
  { field: 'companyAddress', key: 'company.address' },
  { field: 'companyState', key: 'company.state' },
  { field: 'companySac', key: 'company.sac' },
] as const satisfies readonly {
  field: string;
  key: SettingKey;
  toView?: (v: any) => unknown;
  toStore?: (v: any) => unknown;
}[];

export interface PricingDefaults {
  taxRateBp: number;
  nightStart: string;
  nightEnd: string;
}

export interface CompanyDetails {
  legalName: string;
  gstin: string;
  address: string;
  state: string;
  sac: string;
}

/** The settings as the API shows them. */
export interface SettingsView {
  gstRatePercent: number;
  nightStart: string;
  nightEnd: string;
  vendorResponseMinutes: number;
  extraKmToleranceKm: number;
  rescheduleCutoffHours: number;
  maxReschedules: number;
  companyLegalName: string;
  companyGstin: string;
  companyAddress: string;
  companyState: string;
  companySac: string;
}

/** Adds settings that don't exist yet; never overwrites what Super Admin set. */
export async function seedPlatformSettings(
  db: PgAsyncDatabase<any, any>,
): Promise<void> {
  await db
    .insert(platformSettings)
    .values(
      Object.entries(SETTING_DEFAULTS).map(([key, value]) => ({ key, value })),
    )
    .onConflictDoNothing({ target: platformSettings.key });
}

@Injectable()
export class SettingsService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async pricingDefaults(): Promise<PricingDefaults> {
    const v = await this.read();
    return {
      taxRateBp: v['pricing.gst_rate_bp'],
      nightStart: v['pricing.night_start'],
      nightEnd: v['pricing.night_end'],
    };
  }

  async vendorResponseMinutes(): Promise<number> {
    return (await this.read())['dispatch.vendor_response_minutes'];
  }

  async extraKmToleranceKm(db?: PgAsyncDatabase<any, any>): Promise<number> {
    return (await this.read(db))['billing.extra_km_tolerance_km'];
  }

  async reschedulePolicy(
    db?: PgAsyncDatabase<any, any>,
  ): Promise<{ cutoffHours: number; maxReschedules: number }> {
    const v = await this.read(db);
    return {
      cutoffHours: v['bookings.reschedule_cutoff_hours'],
      maxReschedules: v['bookings.max_reschedules'],
    };
  }

  /** The invoicing company, or null until legal name, GSTIN and state are set. */
  async company(
    db?: PgAsyncDatabase<any, any>,
  ): Promise<CompanyDetails | null> {
    const v = await this.read(db);
    const company = {
      legalName: v['company.legal_name'],
      gstin: v['company.gstin'],
      address: v['company.address'],
      state: v['company.state'],
      sac: v['company.sac'],
    };
    return company.legalName && company.gstin && company.state ? company : null;
  }

  async view(): Promise<SettingsView> {
    const v = await this.read();
    return Object.fromEntries(
      FIELDS.map((f) => [
        f.field,
        'toView' in f ? f.toView(v[f.key] as number) : v[f.key],
      ]),
    ) as unknown as SettingsView;
  }

  /** Changes settings and records the change in the audit log. */
  async update(
    changes: Partial<SettingsView>,
    user: AuthUser,
  ): Promise<SettingsView> {
    const updates: Partial<Record<SettingKey, string | number>> = {};
    for (const f of FIELDS) {
      const value = (changes as Record<string, unknown>)[f.field];
      if (value === undefined) continue;
      updates[f.key] = ('toStore' in f ? f.toStore(value as number) : value) as
        string | number;
    }
    const keys = Object.keys(updates) as SettingKey[];
    if (keys.length === 0) return this.view();

    await this.db.transaction(async (tx) => {
      const before = await this.read(tx);
      for (const key of keys) {
        await tx
          .insert(platformSettings)
          .values({ key, value: updates[key], updatedBy: user.id })
          .onConflictDoUpdate({
            target: platformSettings.key,
            set: {
              value: updates[key],
              updatedBy: user.id,
              updatedAt: sql`now()`,
            },
          });
      }
      await recordAudit(tx, {
        action: 'settings.configure',
        module: 'settings',
        actor: { userId: user.id, roles: user.roles.map((r) => r.key) },
        entityType: 'platform_settings',
        previousValue: Object.fromEntries(keys.map((k) => [k, before[k]])),
        newValue: updates,
      });
    });
    return this.view();
  }

  private async read(db: PgAsyncDatabase<any, any> = this.db): Promise<Values> {
    const rows = await db
      .select()
      .from(platformSettings)
      .where(inArray(platformSettings.key, Object.keys(SETTING_DEFAULTS)));
    const values: Record<string, unknown> = { ...SETTING_DEFAULTS };
    for (const row of rows) values[row.key] = row.value;
    return values as Values;
  }
}
