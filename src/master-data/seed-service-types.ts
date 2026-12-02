import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { serviceTypes } from '../database/schema.js';

/** The service types the platform's booking and pricing code knows (Super Admin UI §12). */
export const SERVICE_TYPES = [
  {
    key: 'one_way',
    name: 'One-Way Outstation',
    description: 'Drop to another city; pay one way.',
    minLeadMinutes: 120,
    sortOrder: 1,
  },
  {
    key: 'round_trip',
    name: 'Round-Trip Outstation',
    description: 'Travel to another city and back with the same cab.',
    minLeadMinutes: 120,
    sortOrder: 2,
  },
  {
    key: 'airport',
    name: 'Airport Transfer',
    description: 'Pickup from or drop to the airport.',
    minLeadMinutes: 60,
    sortOrder: 3,
  },
  {
    key: 'local_rental',
    name: 'Local Rental',
    description: 'Hourly packages within the city.',
    minLeadMinutes: 60,
    sortOrder: 4,
  },
] as const;

export type ServiceTypeKey = (typeof SERVICE_TYPES)[number]['key'];

/**
 * Inserts missing service types. Existing rows are left as they are, so names,
 * lead times and availability set by admins survive restarts.
 */
export async function seedServiceTypes(
  db: PgAsyncDatabase<any, any>,
): Promise<void> {
  await db
    .insert(serviceTypes)
    .values(SERVICE_TYPES.map((s) => ({ ...s })))
    .onConflictDoNothing({ target: serviceTypes.key });
}
