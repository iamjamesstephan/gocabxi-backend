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
} as const;

type SettingKey = keyof typeof SETTING_DEFAULTS;

export interface PricingDefaults {
  taxRateBp: number;
  nightStart: string;
  nightEnd: string;
}

/** The settings as the API shows them. */
export interface SettingsView {
  gstRatePercent: number;
  nightStart: string;
  nightEnd: string;
  vendorResponseMinutes: number;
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
    const values = await this.read();
    return {
      taxRateBp: values['pricing.gst_rate_bp'],
      nightStart: values['pricing.night_start'],
      nightEnd: values['pricing.night_end'],
    };
  }

  async view(): Promise<SettingsView> {
    const d = await this.pricingDefaults();
    return {
      gstRatePercent: bpToPercent(d.taxRateBp),
      nightStart: d.nightStart,
      nightEnd: d.nightEnd,
      vendorResponseMinutes: await this.vendorResponseMinutes(),
    };
  }

  async vendorResponseMinutes(): Promise<number> {
    return (await this.read())['dispatch.vendor_response_minutes'];
  }

  /** Changes settings and records the change in the audit log. */
  async update(
    changes: Partial<SettingsView>,
    user: AuthUser,
  ): Promise<SettingsView> {
    const updates: Partial<Record<SettingKey, string | number>> = {};
    if (changes.gstRatePercent !== undefined) {
      updates['pricing.gst_rate_bp'] = percentToBp(changes.gstRatePercent);
    }
    if (changes.nightStart !== undefined) {
      updates['pricing.night_start'] = changes.nightStart;
    }
    if (changes.nightEnd !== undefined) {
      updates['pricing.night_end'] = changes.nightEnd;
    }
    if (changes.vendorResponseMinutes !== undefined) {
      updates['dispatch.vendor_response_minutes'] =
        changes.vendorResponseMinutes;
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

  private async read(db: PgAsyncDatabase<any, any> = this.db) {
    const rows = await db
      .select()
      .from(platformSettings)
      .where(inArray(platformSettings.key, Object.keys(SETTING_DEFAULTS)));
    const values: Record<string, unknown> = { ...SETTING_DEFAULTS };
    for (const row of rows) values[row.key] = row.value;
    return values as {
      'pricing.gst_rate_bp': number;
      'pricing.night_start': string;
      'pricing.night_end': string;
      'dispatch.vendor_response_minutes': number;
    };
  }
}
