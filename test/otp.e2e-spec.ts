import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { auditLogs, users } from '../src/database/schema.js';
import { REDIS } from '../src/redis/redis.module.js';
import { bootstrapSuperAdmin } from '../src/users/bootstrap-super-admin.js';
import type { FakeRedis } from './fake-redis.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

describe('OTP sign-in (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  const http = () => request(app.getHttpServer());
  const requestOtp = (mobile: string) =>
    http().post('/api/v1/auth/otp/request').send({ mobile });
  const verifyOtp = (mobile: string, code: string, fullName?: string) =>
    http().post('/api/v1/auth/otp/verify').send({ mobile, code, fullName });
  /** Skips the 30 s resend wait between requests in a test. */
  const skipCooldown = (mobile: string) =>
    (app.get(REDIS) as FakeRedis).del(`auth:otp:cooldown:${mobile}`);

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms));
    await bootstrapSuperAdmin(
      db,
      {
        name: 'Owner',
        mobile: '+919876543210',
        password: 'correct-horse-battery',
      },
      fastHasher,
    );
  });

  afterAll(async () => {
    await close();
  });

  it('rejects a number without country code', async () => {
    await requestOtp('9876543210').expect(400);
    await verifyOtp('+919000000001', '12').expect(400);
  });

  it('registers a new customer on first sign-in', async () => {
    const mobile = '+919000000001';
    const res = await requestOtp('+91 90000 00001').expect(200);
    expect(res.body).toMatchObject({ expiresIn: 300, resendAfter: 30 });
    const code = sms.lastCodeFor(mobile)!;
    expect(code).toMatch(/^\d{6}$/);

    const wrong = code === '000000' ? '111111' : '000000';
    await verifyOtp(mobile, wrong).expect(401);

    const ok = await verifyOtp(mobile, code, 'Ravi Kumar').expect(200);
    expect(ok.body).toMatchObject({
      tokenType: 'Bearer',
      isNewUser: true,
      user: {
        fullName: 'Ravi Kumar',
        mobile,
        roles: [{ key: 'customer', scope: 'customer', vendorId: null }],
      },
    });
    const me = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${ok.body.accessToken}`)
      .expect(200);
    expect(me.body.permissions).toEqual([]);

    const [row] = await db.select().from(users).where(eq(users.mobile, mobile));
    expect(row.mobileVerifiedAt).toBeInstanceOf(Date);
    expect(row.passwordHash).toBeNull();
    const created = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, row.id));
    expect(created.map((a) => a.action)).toEqual(
      expect.arrayContaining(['users.create', 'auth.login']),
    );

    // A code works once.
    await verifyOtp(mobile, code).expect(401);
  });

  it('signs an existing customer in without creating a second account', async () => {
    const mobile = '+919000000001';
    await skipCooldown(mobile);
    await requestOtp(mobile).expect(200);
    const res = await verifyOtp(
      mobile,
      sms.lastCodeFor(mobile)!,
      'Other Name',
    ).expect(200);
    expect(res.body.isNewUser).toBe(false);
    expect(res.body.user.fullName).toBe('Ravi Kumar');
    const rows = await db.select().from(users).where(eq(users.mobile, mobile));
    expect(rows).toHaveLength(1);
  });

  it('enforces the resend wait with 429 and Retry-After', async () => {
    const mobile = '+919000000002';
    await requestOtp(mobile).expect(200);
    const again = await requestOtp(mobile).expect(429);
    expect(Number(again.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('discards the code after 5 wrong guesses', async () => {
    const mobile = '+919000000003';
    await requestOtp(mobile).expect(200);
    const code = sms.lastCodeFor(mobile)!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await verifyOtp(mobile, wrong).expect(401);
    await verifyOtp(mobile, code).expect(401);
  });

  it('caps requests per number per hour', async () => {
    const mobile = '+919000000004';
    for (let i = 0; i < 5; i++) {
      await skipCooldown(mobile);
      await requestOtp(mobile).expect(200);
    }
    await skipCooldown(mobile);
    await requestOtp(mobile).expect(429);
  });

  it('sends nothing to a staff number and answers the same way', async () => {
    const before = sms.sent.length;
    const res = await requestOtp('+919876543210').expect(200);
    expect(res.body.message).toMatch(/If this number can sign in/);
    expect(sms.sent.length).toBe(before);
    await verifyOtp('+919876543210', '123456').expect(401);
  });

  it('answers 503 when the SMS fails, and allows an immediate retry', async () => {
    const mobile = '+919000000005';
    sms.fail = true;
    try {
      await requestOtp(mobile).expect(503);
    } finally {
      sms.fail = false;
    }
    await requestOtp(mobile).expect(200);
  });
});
