// In-process PostgreSQL (PGlite) with the real migrations applied, for tests.
import { PGlite } from '@electric-sql/pglite';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { MIGRATIONS_FOLDER } from '../src/database/migrate.js';

export async function createTestDb(): Promise<{
  db: PgliteDatabase;
  close: () => Promise<void>;
}> {
  const client = new PGlite();
  const db = drizzle({ client });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db, close: () => client.close() };
}

/** PostgreSQL SQLSTATE of an error, looking through Drizzle's wrapping. */
export function pgErrorCode(error: unknown): string | undefined {
  for (let e: any = error; e; e = e.cause) {
    if (typeof e.code === 'string' && /^\d{5}$/.test(e.code)) return e.code;
  }
  return undefined;
}
