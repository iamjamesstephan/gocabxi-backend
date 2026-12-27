// Runs the real migrations and seed against an in-process PostgreSQL (PGlite).
import { count, eq } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { createTestDb, pgErrorCode } from '../../test/pg-test-db.js';
import type { Database } from '../database/database.module.js';
import { roles, vendors } from '../database/schema.js';
import { RolesService } from './roles.service.js';
import { SYSTEM_ROLES, seedSystemRoles } from './system-roles.js';

describe('roles table (PostgreSQL)', () => {
  let db: PgliteDatabase;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
  });

  afterAll(async () => {
    await close();
  });

  it('seeds the 10 system roles, and re-seeding adds no duplicates', async () => {
    await seedSystemRoles(db);
    await seedSystemRoles(db);
    const [{ total }] = await db.select({ total: count() }).from(roles);
    expect(total).toBe(SYSTEM_ROLES.length);
    expect(SYSTEM_ROLES).toHaveLength(10);
  });

  it('re-seeding restores a changed system role name', async () => {
    await db
      .update(roles)
      .set({ name: 'Renamed' })
      .where(eq(roles.key, 'finance'));
    await seedSystemRoles(db);
    const [finance] = await db
      .select()
      .from(roles)
      .where(eq(roles.key, 'finance'));
    expect(finance.name).toBe('Finance');
    expect(finance.isSystem).toBe(true);
  });

  it('rejects a second system role with the same key', async () => {
    const error = await db
      .insert(roles)
      .values({ key: 'admin', name: 'Dup', scope: 'platform' })
      .catch((e: unknown) => e);
    expect(pgErrorCode(error)).toBe('23505');
  });

  it('allows the same key for a vendor custom role, once per vendor', async () => {
    const [{ id: vendorId }] = await db
      .insert(vendors)
      .values({
        code: 'VND-TEST01',
        displayName: 'Test vendor',
        contactName: 'Owner',
        mobile: '+919000000001',
      })
      .returning({ id: vendors.id });
    await db.insert(roles).values({
      key: 'admin',
      name: 'Vendor admin',
      scope: 'vendor',
      vendorId,
    });
    const error = await db
      .insert(roles)
      .values({ key: 'admin', name: 'Again', scope: 'vendor', vendorId })
      .catch((e: unknown) => e);
    expect(pgErrorCode(error)).toBe('23505');
  });

  it('RolesService lists only system roles, in hierarchy order', async () => {
    const service = new RolesService(db as unknown as Database);
    const list = await service.listSystemRoles();
    expect(list.map((r) => r.key)).toEqual(SYSTEM_ROLES.map((r) => r.key));
    expect(list.every((r) => r.vendorId === null)).toBe(true);
  });
});
