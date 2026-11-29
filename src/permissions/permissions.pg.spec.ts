// Permission catalog and default grants against real PostgreSQL (PGlite).
import { and, count, eq } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { createTestDb } from '../../test/pg-test-db.js';
import type { Database } from '../database/database.module.js';
import { seedReferenceData } from '../database/migrate.js';
import { permissions, rolePermissions, roles } from '../database/schema.js';
import { RolesService } from '../roles/roles.service.js';
import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions.js';
import { PERMISSIONS } from './permission-catalog.js';

describe('permissions (PostgreSQL)', () => {
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  let service: RolesService;

  const permissionsOf = async (role: string) =>
    (await service.listSystemRolePermissions(role)) ?? [];

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    service = new RolesService(db as unknown as Database);
  });

  afterAll(async () => {
    await close();
  });

  it('creates every catalog permission on first seed, none on the second', async () => {
    expect((await seedReferenceData(db)).created).toBe(PERMISSIONS.length);
    expect((await seedReferenceData(db)).created).toBe(0);
    const [{ total }] = await db.select({ total: count() }).from(permissions);
    expect(total).toBe(PERMISSIONS.length);
  });

  it('grants super_admin every permission', async () => {
    expect(await permissionsOf('super_admin')).toHaveLength(PERMISSIONS.length);
  });

  it('grants each system role exactly its defaults', async () => {
    for (const [role, keys] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      expect(await permissionsOf(role)).toEqual([...new Set(keys)].sort());
    }
  });

  it('keeps a permission removed from a role removed after re-seeding', async () => {
    const [dispatcher] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, 'vendor_dispatcher'));
    const [reassign] = await db
      .select({ id: permissions.id })
      .from(permissions)
      .where(eq(permissions.key, 'dispatch.reassign'));
    await db
      .delete(rolePermissions)
      .where(
        and(
          eq(rolePermissions.roleId, dispatcher.id),
          eq(rolePermissions.permissionId, reassign.id),
        ),
      );

    await seedReferenceData(db);

    expect(await permissionsOf('vendor_dispatcher')).not.toContain(
      'dispatch.reassign',
    );
  });

  it('gives super_admin back a permission removed from it', async () => {
    const [superAdmin] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, 'super_admin'));
    await db
      .delete(rolePermissions)
      .where(eq(rolePermissions.roleId, superAdmin.id));

    await seedReferenceData(db);

    expect(await permissionsOf('super_admin')).toHaveLength(PERMISSIONS.length);
  });

  it('returns null for an unknown role', async () => {
    expect(await service.listSystemRolePermissions('nobody')).toBeNull();
  });
});
