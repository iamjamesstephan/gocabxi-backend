import type { INestApplication } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { auditLogs, users } from '../src/database/schema.js';
import { PERMISSIONS } from '../src/permissions/permission-catalog.js';
import { bootstrapSuperAdmin } from '../src/users/bootstrap-super-admin.js';
import { createTestApp, fastHasher } from './test-app.js';

const ADMIN = {
  name: 'Platform Owner',
  mobile: '+919876543210',
  email: 'owner@gocabxi.com',
  password: 'correct-horse-battery',
};

describe('Auth (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const http = () => request(app.getHttpServer());
  const login = (identifier: string, password: string) =>
    http().post('/api/v1/auth/login').send({ identifier, password });

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp());
    await bootstrapSuperAdmin(db, ADMIN, fastHasher);
  });

  afterAll(async () => {
    await close();
  });

  it('keeps health and the temporary role endpoints public', async () => {
    await http().get('/api/v1/health').expect(200);
    await http().get('/api/v1/roles').expect(200);
    await http().get('/api/v1/permissions').expect(200);
  });

  it('rejects a protected route without a token', async () => {
    const res = await http().get('/api/v1/auth/me').expect(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer/);
  });

  it('answers a wrong password and an unknown account identically', async () => {
    const wrong = await login(ADMIN.mobile, 'not-the-password').expect(401);
    const unknown = await login('+919000000000', 'whatever-password').expect(
      401,
    );
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.message).toBe('Invalid credentials');
  });

  it('validates the body', async () => {
    await http().post('/api/v1/auth/login').send({}).expect(400);
  });

  it('signs in with mobile or email, and /me returns roles and permissions', async () => {
    const byEmail = await login('OWNER@gocabxi.com', ADMIN.password).expect(
      200,
    );
    expect(byEmail.body.user.roles).toEqual([
      { key: 'super_admin', vendorId: null },
    ]);

    const res = await login('+91 98765 43210', ADMIN.password).expect(200);
    expect(res.body).toMatchObject({
      tokenType: 'Bearer',
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|scrypt/);

    const me = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .expect(200);
    expect(me.body.fullName).toBe(ADMIN.name);
    expect(me.body.permissions).toHaveLength(PERMISSIONS.length);

    const [user] = await db
      .select({ lastLoginAt: users.lastLoginAt })
      .from(users)
      .where(eq(users.mobile, ADMIN.mobile));
    expect(user.lastLoginAt).toBeInstanceOf(Date);
  });

  it('rotates refresh tokens and revokes the sign-in when one is reused', async () => {
    const signIn = await login(ADMIN.email, ADMIN.password).expect(200);
    const first = signIn.body.refreshToken;

    const rotated = await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first })
      .expect(200);
    expect(rotated.body.refreshToken).not.toBe(first);

    // Reusing the spent token: 401, and the newer token dies with it.
    await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first })
      .expect(401);
    await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: rotated.body.refreshToken })
      .expect(401);

    const reused = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.refresh_token_reused'));
    expect(reused).toHaveLength(1);
  });

  it('logout makes the refresh token unusable', async () => {
    const signIn = await login(ADMIN.email, ADMIN.password).expect(200);
    await http()
      .post('/api/v1/auth/logout')
      .send({ refreshToken: signIn.body.refreshToken })
      .expect(204);
    await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: signIn.body.refreshToken })
      .expect(401);
  });

  it('does not let a suspended user sign in or use an existing token', async () => {
    const signIn = await login(ADMIN.email, ADMIN.password).expect(200);
    await db
      .update(users)
      .set({ status: 'suspended' })
      .where(eq(users.email, ADMIN.email));
    try {
      await login(ADMIN.email, ADMIN.password).expect(401);
      await http()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${signIn.body.accessToken}`)
        .expect(401);
    } finally {
      await db
        .update(users)
        .set({ status: 'active' })
        .where(eq(users.email, ADMIN.email));
    }
  });

  it('audits sign-ins, successful and failed', async () => {
    const rows = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'auth.login'));
    expect(rows.some((r) => r.result === 'success' && r.actorUserId)).toBe(
      true,
    );
    const failed = rows.filter((r) => r.result === 'failure');
    expect(failed.map((r) => (r.metadata as any).reason)).toEqual(
      expect.arrayContaining(['wrong_password', 'unknown_account', 'inactive']),
    );
    expect(JSON.stringify(rows)).not.toContain(ADMIN.password);
    expect(JSON.stringify(failed)).not.toContain('9000000000');
  });

  it('blocks an account after 5 failed attempts with 429 and Retry-After', async () => {
    const target = '+919111111111';
    for (let i = 0; i < 5; i++)
      await login(target, 'wrong-password').expect(401);
    const blocked = await login(target, 'wrong-password').expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    const throttled = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'auth.login'),
          eq(auditLogs.result, 'failure'),
        ),
      );
    expect(throttled.length).toBeGreaterThanOrEqual(5);
  });
});
