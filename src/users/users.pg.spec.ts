// users / user_roles and the Super Admin bootstrap against real PostgreSQL (PGlite).
import { PasswordHasher } from '@nestjs/authentication';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { createTestDb, pgErrorCode } from '../../test/pg-test-db.js';
import type { Database } from '../database/database.module.js';
import { seedReferenceData } from '../database/migrate.js';
import { roles, userRoles, users } from '../database/schema.js';
import { RolesService } from '../roles/roles.service.js';
import { bootstrapSuperAdmin } from './bootstrap-super-admin.js';

const hasher = new PasswordHasher({ logN: 10 });
const settings = {
  name: 'Platform Owner',
  mobile: '+91 98765 43210',
  email: 'Owner@GoCabxi.com',
  password: 'correct-horse-battery',
};

describe('users (PostgreSQL)', () => {
  let db: PgliteDatabase;
  let close: () => Promise<void>;

  const roleId = async (key: string) =>
    (
      await db
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.key, key), isNull(roles.vendorId)))
    )[0].id;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    await seedReferenceData(db);
  });

  afterAll(async () => {
    await close();
  });

  describe('bootstrapSuperAdmin', () => {
    it('skips when no settings are given', async () => {
      await expect(bootstrapSuperAdmin(db, {}, hasher)).resolves.toBe(
        'skipped',
      );
    });

    it('rejects invalid settings without creating anything', async () => {
      await expect(
        bootstrapSuperAdmin(
          db,
          { name: 'X', mobile: '98765', password: 'short' },
          hasher,
        ),
      ).rejects.toThrow(/SUPER_ADMIN_MOBILE.*SUPER_ADMIN_PASSWORD/);
      expect(await db.select().from(users)).toHaveLength(0);
    });

    it('creates the Super Admin with a normalised mobile and email', async () => {
      await expect(bootstrapSuperAdmin(db, settings, hasher)).resolves.toBe(
        'created',
      );
      const [user] = await db.select().from(users);
      expect(user).toMatchObject({
        fullName: 'Platform Owner',
        mobile: '+919876543210',
        email: 'owner@gocabxi.com',
        status: 'active',
      });
      expect(user.passwordHash).toMatch(/^\$scrypt\$/);
      await expect(
        hasher.verify(settings.password, user.passwordHash),
      ).resolves.toBe(true);

      const held = await db
        .select({ roleId: userRoles.roleId })
        .from(userRoles)
        .where(eq(userRoles.userId, user.id));
      expect(held).toEqual([{ roleId: await roleId('super_admin') }]);
    });

    it('does nothing once a Super Admin exists', async () => {
      await expect(bootstrapSuperAdmin(db, settings, hasher)).resolves.toBe(
        'exists',
      );
      expect(await db.select().from(users)).toHaveLength(1);
    });
  });

  describe('constraints', () => {
    it('rejects a second active user with the same mobile or email', async () => {
      const mobileError = await db
        .insert(users)
        .values({ fullName: 'Dup', mobile: '+919876543210' })
        .catch((e: unknown) => e);
      expect(pgErrorCode(mobileError)).toBe('23505');

      const emailError = await db
        .insert(users)
        .values({
          fullName: 'Dup',
          mobile: '+919000000001',
          email: 'owner@gocabxi.com',
        })
        .catch((e: unknown) => e);
      expect(pgErrorCode(emailError)).toBe('23505');
    });

    it('frees the mobile of a soft-deleted user', async () => {
      const [old] = await db
        .insert(users)
        .values({ fullName: 'Old', mobile: '+919000000002' })
        .returning();
      await db
        .update(users)
        .set({ deletedAt: new Date() })
        .where(eq(users.id, old.id));
      await expect(
        db.insert(users).values({ fullName: 'New', mobile: '+919000000002' }),
      ).resolves.toBeDefined();
    });

    it('rejects giving a user the same role twice', async () => {
      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.mobile, '+919876543210'));
      const error = await db
        .insert(userRoles)
        .values({ userId: user.id, roleId: await roleId('super_admin') })
        .catch((e: unknown) => e);
      expect(pgErrorCode(error)).toBe('23505');
    });

    it('blocks deleting a role that users still hold', async () => {
      const error = await db
        .delete(roles)
        .where(eq(roles.key, 'super_admin'))
        .catch((e: unknown) => e);
      expect(pgErrorCode(error)).toBe('23001'); // restrict_violation (ON DELETE RESTRICT)
    });
  });

  it('counts users per role', async () => {
    const list = await new RolesService(
      db as unknown as Database,
    ).listSystemRoles();
    const byKey = Object.fromEntries(list.map((r) => [r.key, r.userCount]));
    expect(byKey.super_admin).toBe(1);
    expect(byKey.admin).toBe(0);
  });
});
