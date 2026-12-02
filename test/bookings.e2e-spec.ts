import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
  cities,
  cityServiceTypes,
  pricingRules,
  quotes,
  roles,
  serviceTypes,
  userRoles,
  users,
  vehicleCategories,
} from '../src/database/schema.js';
import { DistanceService } from '../src/maps/distance.service.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const fakeDistance = {
  drivingKm: vi.fn(async () => ({ km: 300, source: 'google' as const })),
};
const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString();

describe('Bookings (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  let chennai: string;
  let sedan: string;
  let suv: string;
  let ravi: string; // customer token
  let meena: string; // another customer
  let nameless: string; // customer without a name yet
  let ops: string;
  let finance: string;
  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const userWithRole = async (
    mobile: string,
    roleKey: string,
    fullName = roleKey,
  ) => {
    const [user] = await db
      .insert(users)
      .values({
        fullName,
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

  const newQuote = async () => {
    const res = await http()
      .post('/api/v1/quotes')
      .send({
        serviceType: 'one_way',
        pickup: {
          address: 'T Nagar',
          latitude: 13.04,
          longitude: 80.23,
          cityId: chennai,
        },
        drop: { address: 'Vellore', latitude: 12.92, longitude: 79.13 },
        pickupAt: inDays(2),
        passengers: 2,
      })
      .expect(201);
    return res.body.id as string;
  };

  const book = (token: string, body: object, key?: string) => {
    const req = http().post('/api/v1/bookings').set(auth(token));
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(new FakeSms(), [
      [DistanceService, fakeDistance],
    ]));
    const [oneWay] = await db
      .select({ id: serviceTypes.id })
      .from(serviceTypes)
      .where(eq(serviceTypes.key, 'one_way'));
    [{ id: chennai }] = await db
      .insert(cities)
      .values({ name: 'Chennai', state: 'Tamil Nadu' })
      .returning({ id: cities.id });
    await db
      .insert(cityServiceTypes)
      .values({ cityId: chennai, serviceTypeId: oneWay.id });
    [{ id: sedan }, { id: suv }] = await db
      .insert(vehicleCategories)
      .values([
        { name: 'Sedan', seatingCapacity: 4 },
        { name: 'SUV', seatingCapacity: 7 },
      ])
      .returning({ id: vehicleCategories.id });
    await db.insert(pricingRules).values({
      name: 'Sedan one way',
      serviceTypeId: oneWay.id,
      vehicleCategoryId: sedan,
      method: 'per_km',
      perKmPaise: 1_200,
    });

    ravi = await userWithRole('+919000000401', 'customer', 'Ravi Kumar');
    meena = await userWithRole('+919000000402', 'customer', 'Meena');
    nameless = await userWithRole('+919000000403', 'customer', '');
    ops = await userWithRole('+919000000404', 'operations_executive');
    finance = await userWithRole('+919000000405', 'finance');
  });

  afterAll(async () => {
    await close();
  });

  it('has the unique constraints the reference retry relies on', async () => {
    const res = await db.execute(
      sql`select conname from pg_constraint
          where conrelid = 'bookings'::regclass and contype = 'u' order by conname`,
    );
    expect((res as any).rows.map((r: any) => r.conname)).toEqual([
      'bookings_quote_id_key',
      'bookings_reference_key',
    ]);
  });

  it('needs sign-in to book', async () => {
    await http().post('/api/v1/bookings').send({}).expect(401);
  });

  describe('booking a quote', () => {
    let reference: string;

    it('creates a booking with the quoted fare, pending payment', async () => {
      const quoteId = await newQuote();
      const res = await book(ravi, {
        quoteId,
        vehicleCategoryId: sedan,
        specialNotes: 'Two bags',
      }).expect(201);
      reference = res.body.reference;
      expect(reference).toMatch(/^GCX-[2-9A-HJ-NP-Z]{6}$/);
      expect(res.body).toMatchObject({
        status: 'pending_payment',
        serviceType: 'one_way',
        vehicleCategory: { name: 'Sedan' },
        passengers: 2,
        distanceKm: 300,
        passenger: { name: 'Ravi Kumar', mobile: '+919000000401' },
        specialNotes: 'Two bags',
        // 300 × 12 = 3600, + 5% = 3780
        fare: { total: 3780 },
      });
    });

    it('keeps the booked fare when prices change later', async () => {
      await db.update(pricingRules).set({ perKmPaise: 5_000 });
      const res = await http()
        .get(`/api/v1/bookings/${reference}`)
        .set(auth(ravi))
        .expect(200);
      expect(res.body.fare.total).toBe(3780);
      await db.update(pricingRules).set({ perKmPaise: 1_200 });
    });

    it('books a quote only once', async () => {
      const quoteId = await newQuote();
      await book(ravi, { quoteId, vehicleCategoryId: sedan }).expect(201);
      const again = await book(meena, {
        quoteId,
        vehicleCategoryId: sedan,
      }).expect(409);
      expect(again.body.message).toBe('This quote has already been booked');
    });

    it('returns the same booking for a retried request with the same Idempotency-Key', async () => {
      const quoteId = await newQuote();
      const first = await book(
        ravi,
        { quoteId, vehicleCategoryId: sedan },
        'tap-123',
      ).expect(201);
      const retry = await book(
        ravi,
        { quoteId, vehicleCategoryId: sedan },
        'tap-123',
      ).expect(200);
      expect(retry.body.reference).toBe(first.body.reference);
      await book(ravi, { quoteId, vehicleCategoryId: sedan }, 'tap-456').expect(
        409,
      );
    });

    it('rejects an expired quote, a vehicle not quoted, and a missing name', async () => {
      const expired = await newQuote();
      await db
        .update(quotes)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(quotes.id, expired));
      const res = await book(ravi, {
        quoteId: expired,
        vehicleCategoryId: sedan,
      }).expect(400);
      expect(res.body.message).toBe('This quote has expired. Get a new quote.');

      // The SUV has no pricing rule, so it isn't in the quote.
      await book(ravi, {
        quoteId: await newQuote(),
        vehicleCategoryId: suv,
      }).expect(400);

      const quoteId = await newQuote();
      const noName = await book(nameless, {
        quoteId,
        vehicleCategoryId: sedan,
      }).expect(400);
      expect(noName.body.message).toBe('passengerName is required');
      await book(nameless, {
        quoteId,
        vehicleCategoryId: sedan,
        passengerName: 'Arun',
      }).expect(201);
    });

    it('shows customers only their own bookings', async () => {
      const mine = await http()
        .get('/api/v1/bookings?filter=upcoming')
        .set(auth(ravi))
        .expect(200);
      expect(mine.body.map((b: any) => b.reference)).toContain(reference);
      await http()
        .get(`/api/v1/bookings/${reference}`)
        .set(auth(meena))
        .expect(404);
      const theirs = await http()
        .get('/api/v1/bookings')
        .set(auth(meena))
        .expect(200);
      expect(theirs.body.map((b: any) => b.reference)).not.toContain(reference);
    });

    it('lets the customer cancel, once', async () => {
      const res = await http()
        .post(`/api/v1/bookings/${reference.toLowerCase()}/cancel`)
        .set(auth(ravi))
        .send({ reason: 'Plans changed' })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'cancelled',
        cancelReason: 'Plans changed',
      });
      await http()
        .post(`/api/v1/bookings/${reference}/cancel`)
        .set(auth(ravi))
        .send({})
        .expect(409);
      await http()
        .post(`/api/v1/bookings/${reference}/cancel`)
        .set(auth(meena))
        .send({})
        .expect(404);

      const cancelled = await http()
        .get('/api/v1/bookings?filter=cancelled')
        .set(auth(ravi))
        .expect(200);
      expect(cancelled.body.map((b: any) => b.reference)).toContain(reference);
    });
  });

  describe('staff', () => {
    let reference: string;

    beforeAll(async () => {
      const res = await book(meena, {
        quoteId: await newQuote(),
        vehicleCategoryId: sedan,
        passengerMobile: '+91 98400 12345',
      }).expect(201);
      reference = res.body.reference;
    });

    it('find bookings by reference or passenger mobile', async () => {
      const byRef = await http()
        .get(`/api/v1/admin/bookings?reference=${reference.toLowerCase()}`)
        .set(auth(ops))
        .expect(200);
      expect(byRef.body).toHaveLength(1);
      const byMobile = await http()
        .get('/api/v1/admin/bookings?mobile=%2B919840012345')
        .set(auth(finance))
        .expect(200);
      expect(byMobile.body.map((b: any) => b.reference)).toEqual([reference]);
    });

    it('move a booking along the lifecycle, with history and audit', async () => {
      for (const status of [
        'payment_confirmed',
        'confirmed',
        'vendor_offered',
      ]) {
        await http()
          .post(`/api/v1/admin/bookings/${reference}/status`)
          .set(auth(ops))
          .send({ status })
          .expect(200);
      }
      // Skipping a step is refused.
      const skip = await http()
        .post(`/api/v1/admin/bookings/${reference}/status`)
        .set(auth(ops))
        .send({ status: 'trip_started' })
        .expect(409);
      expect(skip.body.message).toBe(
        'A booking that is vendor_offered cannot become trip_started',
      );
      // Going back needs a reason.
      await http()
        .post(`/api/v1/admin/bookings/${reference}/status`)
        .set(auth(ops))
        .send({ status: 'confirmed' })
        .expect(400);
      const back = await http()
        .post(`/api/v1/admin/bookings/${reference}/status`)
        .set(auth(ops))
        .send({ status: 'confirmed', reason: 'Vendor did not respond' })
        .expect(200);
      expect(back.body.history.map((h: any) => h.to)).toEqual([
        'pending_payment',
        'payment_confirmed',
        'confirmed',
        'vendor_offered',
        'confirmed',
      ]);
      expect(back.body.history[0]).toMatchObject({
        from: null,
        actorType: 'customer',
      });
      expect(back.body.history[4]).toMatchObject({
        actorType: 'staff',
        reason: 'Vendor did not respond',
      });

      const audits = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'bookings.edit'));
      expect(audits.length).toBeGreaterThanOrEqual(4);
    });

    it('need a reason to cancel', async () => {
      await http()
        .post(`/api/v1/admin/bookings/${reference}/status`)
        .set(auth(ops))
        .send({ status: 'cancelled' })
        .expect(400);
    });

    it('need bookings.edit to change status, and staff routes are not for customers', async () => {
      await http()
        .post(`/api/v1/admin/bookings/${reference}/status`)
        .set(auth(finance))
        .send({ status: 'vendor_offered' })
        .expect(403);
      await http().get('/api/v1/admin/bookings').set(auth(ravi)).expect(403);
    });
  });
});
