import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
  cities,
  roles,
  userRoles,
  users,
  vehicleCategories,
} from '../src/database/schema.js';
import { createTestApp, fastHasher } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
/** 10:00 IST on a future day. */
const PICKUP = '2027-01-15T10:00:00+05:30';

describe('Pricing (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  let admin: string;
  let ops: string;
  let finance: string;
  let sedan: string;
  let chennai: string;
  let bengaluru: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object) =>
      http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
  });
  const preview = (body: object) =>
    as(admin).post('/api/v1/admin/pricing-rules/preview', {
      serviceType: 'one_way',
      vehicleCategoryId: sedan,
      distanceKm: 100,
      pickupAt: PICKUP,
      ...body,
    });

  const staffToken = async (mobile: string, roleKey: string) => {
    const [user] = await db
      .insert(users)
      .values({
        fullName: roleKey,
        mobile,
        passwordHash: await fastHasher.hash(PASSWORD),
      })
      .returning({ id: users.id });
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, roleKey), isNull(roles.vendorId)));
    await db.insert(userRoles).values({ userId: user.id, roleId: role.id });
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: mobile, password: PASSWORD })
      .expect(200);
    return res.body.accessToken as string;
  };

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp());
    admin = await staffToken('+919000000301', 'admin');
    ops = await staffToken('+919000000302', 'operations_executive');
    finance = await staffToken('+919000000303', 'finance');
    [{ id: sedan }] = await db
      .insert(vehicleCategories)
      .values({ name: 'Sedan', seatingCapacity: 4 })
      .returning({ id: vehicleCategories.id });
    [{ id: chennai }, { id: bengaluru }] = await db
      .insert(cities)
      .values([
        { name: 'Chennai', state: 'Tamil Nadu' },
        { name: 'Bengaluru', state: 'Karnataka' },
      ])
      .returning({ id: cities.id });
  });

  afterAll(async () => {
    await close();
  });

  it('answers 404 when no rule applies', async () => {
    await preview({}).expect(404);
  });

  it('prices with the all-cities default rule', async () => {
    await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        name: 'Sedan one way (default)',
        serviceType: 'one_way',
        vehicleCategoryId: sedan,
        method: 'per_km',
        baseFarePaise: 30_000,
        perKmPaise: 1_200,
        driverAllowanceMode: 'charged',
        driverAllowancePaise: 15_000,
      })
      .expect(201);

    const res = await preview({ cityId: chennai }).expect(200);
    // 300 + 100 × 12 + 150 = ₹1650, GST 5% ₹82.50
    expect(res.body.rule.name).toBe('Sedan one way (default)');
    expect(res.body.fare).toMatchObject({
      subtotalPaise: 165_000,
      taxPaise: 8_250,
      totalPaise: 173_250,
    });
  });

  it('prefers the pickup city rule, and a fixed route over both', async () => {
    await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        name: 'Chennai sedan one way',
        serviceType: 'one_way',
        vehicleCategoryId: sedan,
        cityId: chennai,
        method: 'per_km',
        perKmPaise: 1_100,
      })
      .expect(201);
    await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        name: 'Chennai to Bengaluru sedan',
        serviceType: 'one_way',
        vehicleCategoryId: sedan,
        cityId: chennai,
        destinationCityId: bengaluru,
        method: 'fixed',
        baseFarePaise: 450_000,
        tollPolicy: 'included',
        tollPaise: 60_000,
      })
      .expect(201);

    const city = await preview({ cityId: chennai }).expect(200);
    expect(city.body.rule.name).toBe('Chennai sedan one way');

    const route = await preview({
      cityId: chennai,
      destinationCityId: bengaluru,
      distanceKm: 346,
    }).expect(200);
    expect(route.body.rule.name).toBe('Chennai to Bengaluru sedan');
    expect(route.body.fare.lines.map((l: any) => l.code)).toEqual([
      'base_fare',
      'toll',
      'tax',
    ]);
    expect(route.body.fare.totalPaise).toBe(Math.round(510_000 * 1.05));

    // Another city falls back to the default.
    const other = await preview({ cityId: bengaluru }).expect(200);
    expect(other.body.rule.name).toBe('Sedan one way (default)');
  });

  it('uses a scheduled price change only from its effective date', async () => {
    const res = await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        name: 'Chennai sedan one way (2027 rates)',
        serviceType: 'one_way',
        vehicleCategoryId: sedan,
        cityId: chennai,
        method: 'per_km',
        perKmPaise: 1_300,
        effectiveFrom: '2027-02-01T00:00:00+05:30',
      })
      .expect(201);
    expect(res.body.serviceType).toBe('one_way');

    const before = await preview({ cityId: chennai }).expect(200);
    expect(before.body.rule.name).toBe('Chennai sedan one way');
    const after = await preview({
      cityId: chennai,
      pickupAt: '2027-02-10T10:00:00+05:30',
    }).expect(200);
    expect(after.body.rule.name).toBe('Chennai sedan one way (2027 rates)');
  });

  it('audits edits with previous values, and a withdrawn rule stops applying', async () => {
    const list = await as(admin)
      .get(`/api/v1/admin/pricing-rules?cityId=${chennai}&serviceType=one_way`)
      .expect(200);
    const route = list.body.find((r: any) => r.destinationCityId === bengaluru);

    await as(admin)
      .patch(`/api/v1/admin/pricing-rules/${route.id}`, {
        baseFarePaise: 470_000,
      })
      .expect(200);
    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.entityId, route.id),
          eq(auditLogs.action, 'pricing.edit'),
        ),
      );
    expect(entry).toMatchObject({
      previousValue: { baseFarePaise: 450_000 },
      newValue: { baseFarePaise: 470_000 },
    });

    await as(admin)
      .patch(`/api/v1/admin/pricing-rules/${route.id}`, { isActive: false })
      .expect(200);
    const res = await preview({
      cityId: chennai,
      destinationCityId: bengaluru,
    }).expect(200);
    expect(res.body.rule.name).toBe('Chennai sedan one way');
  });

  it('rejects invalid rules with a readable 400', async () => {
    const base = {
      name: 'Bad',
      serviceType: 'local_rental',
      vehicleCategoryId: sedan,
    };
    const noHours = await as(admin)
      .post('/api/v1/admin/pricing-rules', { ...base, method: 'package' })
      .expect(400);
    expect(noHours.body.message).toBe('A package rule needs packageHours');

    const routeNoCity = await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        ...base,
        method: 'fixed',
        destinationCityId: bengaluru,
      })
      .expect(400);
    expect(routeNoCity.body.message).toBe('destinationCityId needs a cityId');

    await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        ...base,
        method: 'fixed',
        baseFarePaise: -1,
      })
      .expect(400);
    await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        ...base,
        method: 'fixed',
        vehicleCategoryId: '018f0000-0000-7000-8000-000000000000',
      })
      .expect(400);
    await as(admin)
      .post('/api/v1/admin/pricing-rules', {
        ...base,
        method: 'fixed',
        nightStart: '25:00',
      })
      .expect(400);
  });

  it('lets Operations view and preview but not change prices; Finance has no access', async () => {
    await as(ops).get('/api/v1/admin/pricing-rules').expect(200);
    await as(ops)
      .post('/api/v1/admin/pricing-rules/preview', {
        serviceType: 'one_way',
        vehicleCategoryId: sedan,
        distanceKm: 10,
        pickupAt: PICKUP,
      })
      .expect(200);
    await as(ops)
      .post('/api/v1/admin/pricing-rules', {
        name: 'x',
        serviceType: 'one_way',
        vehicleCategoryId: sedan,
        method: 'fixed',
      })
      .expect(403);
    await as(finance).get('/api/v1/admin/pricing-rules').expect(403);
  });
});
