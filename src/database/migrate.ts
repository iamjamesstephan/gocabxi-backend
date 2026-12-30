import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { seedStandardPages } from '../cms/standard-pages.js';
import { seedCancellationPolicy } from '../cancellation/cancellation-policies.service.js';
import { seedServiceTypes } from '../master-data/seed-service-types.js';
import { seedPermissions } from '../permissions/seed-permissions.js';
import { seedSystemRoles } from '../roles/system-roles.js';
import { seedPlatformSettings } from '../settings/settings.service.js';
import { seedSupportDefaults } from '../support/support-rules.js';

/** ./drizzle at the project root, from both src/database and dist/database. */
export const MIGRATIONS_FOLDER = join(
  import.meta.dirname,
  '..',
  '..',
  'drizzle',
);

/**
 * Applies pending migrations, then seeds reference data.
 * Runs at startup because the Cloudways database only accepts local
 * connections. Safe with one app instance; with several, run it as a release
 * step instead.
 */
export async function migrateAndSeed(db: NodePgDatabase): Promise<void> {
  const logger = new Logger('Database');
  logger.log('Applying migrations...');
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { created } = await seedReferenceData(db);
  logger.log(
    `Migrations applied; system roles and permissions seeded (${created} new permissions)`,
  );
}

/** System roles, service types, then the permission catalog and default grants. Idempotent. */
export async function seedReferenceData(
  db: PgAsyncDatabase<any, any>,
): Promise<{ created: number }> {
  await seedSystemRoles(db);
  await seedServiceTypes(db);
  await seedPlatformSettings(db);
  await seedCancellationPolicy(db);
  await seedSupportDefaults(db);
  await seedStandardPages(db);
  return seedPermissions(db);
}
