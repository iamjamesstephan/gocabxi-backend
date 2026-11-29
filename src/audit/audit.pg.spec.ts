// audit_logs against real PostgreSQL (PGlite), including the append-only trigger.
import { PasswordHasher } from '@nestjs/authentication';
import { eq, sql } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { createTestDb, pgErrorCode } from '../../test/pg-test-db.js';
import { seedReferenceData } from '../database/migrate.js';
import { auditLogs, users } from '../database/schema.js';
import { bootstrapSuperAdmin } from '../users/bootstrap-super-admin.js';
import { recordAudit, redactSecrets } from './record-audit.js';

describe('audit_logs (PostgreSQL)', () => {
  let db: PgliteDatabase;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    await seedReferenceData(db);
  });

  afterAll(async () => {
    await close();
  });

  it('records the first Super Admin creation as a system action', async () => {
    await bootstrapSuperAdmin(
      db,
      {
        name: 'Platform Owner',
        mobile: '+919876543210',
        password: 'correct-horse-battery',
      },
      new PasswordHasher({ logN: 10 }),
    );
    const [user] = await db.select({ id: users.id }).from(users);
    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'users.create'));

    expect(entry).toMatchObject({
      actorUserId: null,
      actorType: 'system',
      module: 'users',
      entityType: 'user',
      entityId: user.id,
      result: 'success',
      newValue: {
        fullName: 'Platform Owner',
        mobile: '+91******3210',
        email: null,
        roles: ['super_admin'],
      },
    });
    expect(JSON.stringify(entry)).not.toContain('correct-horse-battery');
  });

  it('stores a user action with actor, values and request details', async () => {
    await recordAudit(db, {
      action: 'pricing.edit',
      module: 'pricing',
      actor: {
        userId: '018f0000-0000-7000-8000-0000000000aa',
        roles: ['admin'],
      },
      entityType: 'pricing_rule',
      entityId: 'rule-1',
      previousValue: { baseFare: 500 },
      newValue: { baseFare: 550 },
      reason: 'Fuel price change',
      ipAddress: '203.0.113.7',
      userAgent: 'Mozilla/5.0',
    });
    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'pricing.edit'));
    expect(entry).toMatchObject({
      actorType: 'user',
      actorRoles: ['admin'],
      previousValue: { baseFare: 500 },
      newValue: { baseFare: 550 },
      reason: 'Fuel price change',
      ipAddress: '203.0.113.7',
    });
  });

  it('rejects UPDATE, DELETE and TRUNCATE', async () => {
    const update = await db
      .update(auditLogs)
      .set({ reason: 'tampered' })
      .catch((e: unknown) => e);
    const del = await db.delete(auditLogs).catch((e: unknown) => e);
    const truncate = await db
      .execute(sql`truncate audit_logs`)
      .catch((e: unknown) => e);

    for (const error of [update, del, truncate]) {
      expect(pgErrorCode(error)).toBe('42501'); // insufficient_privilege
    }
    const rows = await db.select().from(auditLogs);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.reason !== 'tampered')).toBe(true);
  });

  it('rolls back with the transaction it belongs to', async () => {
    await db
      .transaction(async (tx) => {
        await recordAudit(tx, { action: 'vendors.approve', module: 'vendors' });
        throw new Error('change failed');
      })
      .catch(() => undefined);
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'vendors.approve'));
    expect(rows).toHaveLength(0);
  });
});

describe('redactSecrets', () => {
  it('redacts secret fields at any depth and keeps the rest', () => {
    expect(
      redactSecrets({
        name: 'A',
        password: 'x',
        nested: { password_hash: 'y', refreshToken: 'z', list: [{ otp: '1' }] },
      }),
    ).toEqual({
      name: 'A',
      password: '[redacted]',
      nested: {
        password_hash: '[redacted]',
        refreshToken: '[redacted]',
        list: [{ otp: '[redacted]' }],
      },
    });
  });
});
