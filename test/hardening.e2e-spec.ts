import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, FakeSms } from './test-app.js';

describe('Error codes, security headers and rate limits (e2e)', () => {
  let app: INestApplication<App>;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  const http = () => request(app.getHttpServer());
  let customer: string;

  beforeAll(async () => {
    // Off for the other e2e files; this one checks the limits.
    process.env.RATE_LIMIT_ENABLED = 'true';
    ({ app, close } = await createTestApp(sms));
    const mobile = '+919000002001';
    await http().post('/api/v1/auth/otp/request').send({ mobile }).expect(200);
    const res = await http()
      .post('/api/v1/auth/otp/verify')
      .send({ mobile, code: sms.lastCodeFor(mobile) })
      .expect(200);
    customer = res.body.accessToken;
  });

  afterAll(async () => {
    process.env.RATE_LIMIT_ENABLED = 'false';
    await close();
  });

  describe('error codes', () => {
    it('adds a stable code next to the message', async () => {
      const res = await http()
        .get('/api/v1/bookings/GCX-NOPE')
        .set('Authorization', `Bearer ${customer}`)
        .expect(404);
      expect(res.body).toMatchObject({
        statusCode: 404,
        message: 'Booking not found',
        code: 'BOOKING_NOT_FOUND',
      });
    });

    it('marks validation errors and keeps their list', async () => {
      const res = await http().post('/api/v1/auth/login').send({}).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(Array.isArray(res.body.message)).toBe(true);
    });

    it('falls back to the status for everything else', async () => {
      expect((await http().get('/api/v1/bookings').expect(401)).body.code).toBe(
        'UNAUTHORIZED',
      );
      expect((await http().get('/api/v1/nope').expect(404)).body.code).toBe(
        'NOT_FOUND',
      );
      const staffOnly = await http()
        .get('/api/v1/admin/bookings')
        .set('Authorization', `Bearer ${customer}`)
        .expect(403);
      expect(staffOnly.body.code).toBe('FORBIDDEN');
    });
  });

  it('sends security headers and hides the framework', async () => {
    const res = await http().get('/api/v1/health').expect(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('limits sign-in attempts per IP, with Retry-After', async () => {
    const ip = '203.0.113.7';
    for (let i = 0; i < 10; i++) {
      // A different account each time, so only the per-IP limit applies.
      await http()
        .post('/api/v1/auth/login')
        .set('CF-Connecting-IP', ip)
        .send({
          identifier: `nobody${i}@example.com`,
          password: 'wrong-password',
        })
        .expect(401);
    }
    const limited = await http()
      .post('/api/v1/auth/login')
      .set('CF-Connecting-IP', ip)
      .send({ identifier: 'nobody@example.com', password: 'wrong-password' })
      .expect(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

    // Another client is not affected.
    await http()
      .post('/api/v1/auth/login')
      .set('CF-Connecting-IP', '203.0.113.8')
      .send({ identifier: 'nobody@example.com', password: 'wrong-password' })
      .expect(401);
  });

  it('never limits health checks', async () => {
    for (let i = 0; i < 15; i++) {
      await http()
        .get('/api/v1/health')
        .set('CF-Connecting-IP', '203.0.113.9')
        .expect(200);
    }
  });
});
