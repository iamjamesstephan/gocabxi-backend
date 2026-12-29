import { randomInt } from 'node:crypto';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { supportCategories, supportSlaPolicies } from '../database/schema.js';

export const PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const STATUSES = [
  'open',
  'in_progress',
  'waiting_on_customer',
  'resolved',
  'closed',
] as const;
export type TicketStatus = (typeof STATUSES)[number];

export const TEAMS = ['support', 'operations', 'finance'] as const;

export const CLOSURE_REASONS = [
  'resolved',
  'duplicate',
  'no_response',
  'invalid',
  'other',
] as const;

/** SUP-003: the SRS list; Super Admin can add more or switch them off. */
export const DEFAULT_CATEGORIES = [
  ['payment', 'Payment'],
  ['driver', 'Driver'],
  ['vendor', 'Vendor'],
  ['cancellation', 'Cancellation'],
  ['route', 'Route'],
  ['lost_item', 'Lost item'],
  ['complaint', 'Complaint'],
  ['other', 'Other'],
] as const;

/** SUP-006 starting targets, in minutes (editable). */
export const DEFAULT_SLA: Record<
  Priority,
  { response: number; resolution: number }
> = {
  critical: { response: 30, resolution: 4 * 60 },
  high: { response: 2 * 60, resolution: 24 * 60 },
  medium: { response: 8 * 60, resolution: 48 * 60 },
  low: { response: 24 * 60, resolution: 72 * 60 },
};

/** One step up, for escalation (critical stays critical). */
export function raisePriority(p: Priority): Priority {
  return PRIORITIES[Math.min(PRIORITIES.indexOf(p) + 1, PRIORITIES.length - 1)];
}

/** Statuses the raiser's reply moves back to in_progress. */
export const REOPENED_BY_REPLY: TicketStatus[] = [
  'waiting_on_customer',
  'resolved',
];

/** Where a ticket can still be worked on. */
export const ACTIVE: TicketStatus[] = [
  'open',
  'in_progress',
  'waiting_on_customer',
];

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** e.g. `TKT-7KQ4M2`; callers retry on a collision. */
export function newTicketNumber(): string {
  let code = '';
  for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `TKT-${code}`;
}

export const addMinutes = (d: Date, minutes: number) =>
  new Date(d.getTime() + minutes * 60_000);

/** Seeds the default categories and SLA targets; leaves edited ones alone. */
export async function seedSupportDefaults(
  db: PgAsyncDatabase<any, any>,
): Promise<void> {
  await db
    .insert(supportCategories)
    .values(
      DEFAULT_CATEGORIES.map(([key, name], i) => ({
        key,
        name,
        sortOrder: (i + 1) * 10,
      })),
    )
    .onConflictDoNothing({ target: supportCategories.key });
  await db
    .insert(supportSlaPolicies)
    .values(
      PRIORITIES.map((priority) => ({
        priority,
        responseMinutes: DEFAULT_SLA[priority].response,
        resolutionMinutes: DEFAULT_SLA[priority].resolution,
      })),
    )
    .onConflictDoNothing({ target: supportSlaPolicies.priority });
}
