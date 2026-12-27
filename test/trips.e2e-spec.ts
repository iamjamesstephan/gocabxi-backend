import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  bookings,
  cities,
  cityServiceTypes,
  drivers,
  pricingRules,
  roles,
  serviceTypes,
  userRoles,
  users,
  vehicleCategories,
  vendorCities,
  vendors,
  vendorServiceTypes,
  vendorVehicleCategories,
} from '../src/database/schema.js';
import { DistanceService } from '../src/maps/distance.service.js';
import { RazorpayClient } from '../src/payments/razorpay.client.js';
import { istDate } from '../src/quotes/trip-days.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const KEY_SECRET = 'rzp_test_secret';
const FUTURE = istDate(new Date(Date.now() + 700 * 86_400_000));

const razorpay = {
  keyId: () => 'rzp_test_key',
  keySecret: () => KEY_SECRET,
  webhookSecret: () => 'whsec',
  n: 0,
  async createOrder(input: { amountPaise: number; receipt: string }) {
    return {
      id: `order_${++this.n}`,
      amount: input.amountPaise,
      currency: 'INR',
      receipt: input.receipt,
      status: 'created',
    };
  },
  async createRefund() {
    return {
      id: 'rfnd',
      payment_id: 'p',
      amount: 1,
      status: 'processed' as const,
    };
  },
  async listRefunds() {
    return [];
  },
};

describe('Trips (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let chennai: string;
  let sedan: string;
  let customer: string;
  let admin: string;
  let ops: string;
  let vendorToken: string;
  const pairs: { driverId: string; vehicleId: string; token: string }[] = [];
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  const otpSignIn = async (mobile: string, fullName?: string) => {
    await http().post('/api/v1/auth/otp/request').send({ mobile }).expect(200);
    const res = await http()
      .post('/api/v1/auth/otp/verify')
      .send({ mobile, code: sms.lastCodeFor(mobile), fullName })
      .expect(200);
    return res.body.accessToken as string;
  };
  const staff = async (mobile: string, roleKey: string) => {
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

  /** A paid booking, offered to the vendor, accepted and assigned to `pair`. */
  const assignedBooking = async (hoursAhead: number, pair = pairs[0]) => {
    const quote = await http()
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
        pickupAt: new Date(Date.now() + hoursAhead * 3_600_000).toISOString(),
      })
      .expect(201);
    const booking = await as(customer)
      .post('/api/v1/bookings', {
        quoteId: quote.body.id,
        vehicleCategoryId: sedan,
      })
      .expect(201);
    const reference = booking.body.reference as string;
    const order = await as(customer)
      .post(`/api/v1/bookings/${reference}/payments`)
      .expect(201);
    const paymentId = `pay_${reference}`;
    await as(customer)
      .post('/api/v1/payments/verify', {
        razorpayOrderId: order.body.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: createHmac('sha256', KEY_SECRET)
          .update(`${order.body.orderId}|${paymentId}`)
          .digest('hex'),
      })
      .expect(200);
    const offers = await as(vendorToken)
      .get('/api/v1/vendor/offers?status=offered')
      .expect(200);
    const offer = offers.body.find(
      (o: any) => o.booking.reference === reference,
    );
    await as(vendorToken)
      .post(`/api/v1/vendor/offers/${offer.offerId}/accept`)
      .expect(200);
    await as(vendorToken)
      .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, {
        driverId: pair.driverId,
        vehicleId: pair.vehicleId,
      })
      .expect(200);
    return { reference, offerId: offer.offerId as string };
  };
  const startCode = async (reference: string) =>
    (await as(customer).get(`/api/v1/bookings/${reference}`).expect(200)).body
      .trip.startOtp as string;
  const bookingStatus = async (reference: string) =>
    (
      await db
        .select({ s: bookings.status })
        .from(bookings)
        .where(eq(bookings.reference, reference))
    )[0].s;
  const step = (
    pair: { token: string },
    reference: string,
    name: string,
    body: object = {},
  ) => as(pair.token).post(`/api/v1/driver/trips/${reference}/${name}`, body);

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms, [
      [
        DistanceService,
        { drivingKm: async () => ({ km: 140, source: 'google' }) },
      ],
      [RazorpayClient, razorpay],
    ]));
    const [{ id: oneWay }] = await db
      .select({ id: serviceTypes.id })
      .from(serviceTypes)
      .where(eq(serviceTypes.key, 'one_way'));
    [{ id: chennai }] = await db
      .insert(cities)
      .values({ name: 'Chennai', state: 'Tamil Nadu' })
      .returning({ id: cities.id });
    await db
      .insert(cityServiceTypes)
      .values({ cityId: chennai, serviceTypeId: oneWay });
    [{ id: sedan }] = await db
      .insert(vehicleCategories)
      .values({ name: 'Sedan', seatingCapacity: 4 })
      .returning({ id: vehicleCategories.id });
    await db.insert(pricingRules).values({
      name: 'Sedan one way',
      serviceTypeId: oneWay,
      vehicleCategoryId: sedan,
      method: 'per_km',
      perKmPaise: 1_200,
    });
    admin = await staff('+919000001001', 'admin');
    ops = await staff('+919000001002', 'operations_executive');
    customer = await otpSignIn('+919000001010', 'Ravi Kumar');

    const ownerMobile = '+919000001020';
    const [owner] = await db
      .insert(users)
      .values({ fullName: 'Owner', mobile: ownerMobile })
      .returning({ id: users.id });
    const [vendor] = await db
      .insert(vendors)
      .values({
        code: 'VND-TRIPS1',
        displayName: 'Sri Travels',
        contactName: 'Owner',
        mobile: ownerMobile,
        status: 'active',
        approvedAt: new Date(),
      })
      .returning({ id: vendors.id });
    await db
      .insert(vendorCities)
      .values({ vendorId: vendor.id, cityId: chennai });
    await db
      .insert(vendorServiceTypes)
      .values({ vendorId: vendor.id, serviceTypeId: oneWay });
    await db
      .insert(vendorVehicleCategories)
      .values({ vendorId: vendor.id, vehicleCategoryId: sedan });
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.key, 'vendor_admin'), isNull(roles.vendorId)));
    await db
      .insert(userRoles)
      .values({ userId: owner.id, roleId: role.id, vendorId: vendor.id });
    vendorToken = await otpSignIn(ownerMobile);
    for (let i = 1; i <= 2; i++) {
      const mobile = `+91900000103${i}`;
      const driver = await as(vendorToken)
        .post('/api/v1/vendor/drivers', {
          fullName: `Driver ${i}`,
          mobile,
          licenseNumber: `TN0120110000${i}00`,
          licenseCategory: 'LMV-TR',
          licenseExpiry: FUTURE,
        })
        .expect(201);
      const vehicle = await as(vendorToken)
        .post('/api/v1/vendor/vehicles', {
          registrationNumber: `TN01AB100${i}`,
          make: 'Toyota',
          model: 'Etios',
          vehicleCategoryId: sedan,
          fuelType: 'diesel',
          seatingCapacity: 4,
          insuranceExpiry: FUTURE,
          permitExpiry: FUTURE,
          fitnessExpiry: FUTURE,
        })
        .expect(201);
      await as(admin)
        .post(`/api/v1/admin/drivers/${driver.body.id}/approve`)
        .expect(200);
      await as(admin)
        .post(`/api/v1/admin/vehicles/${vehicle.body.id}/approve`)
        .expect(200);
      await as(vendorToken)
        .post(`/api/v1/vendor/drivers/${driver.body.id}/vehicles`, {
          vehicleId: vehicle.body.id,
        })
        .expect(200);
      pairs.push({
        driverId: driver.body.id,
        vehicleId: vehicle.body.id,
        token: await otpSignIn(mobile),
      });
    }
  });

  afterAll(async () => {
    await close();
  });

  describe('a trip from assignment to completion', () => {
    let reference: string;

    it('gives the customer a start code the driver does not see', async () => {
      ({ reference } = await assignedBooking(48));
      const seen = await as(customer)
        .get(`/api/v1/bookings/${reference}`)
        .expect(200);
      expect(seen.body.trip).toMatchObject({
        status: 'assigned',
        startOtp: expect.stringMatching(/^\d{4}$/),
      });
      const driverView = await as(pairs[0].token)
        .get(`/api/v1/driver/trips/${reference}`)
        .expect(200);
      expect(driverView.body.startOtp).toBeUndefined();
    });

    it('refuses steps out of order and other drivers', async () => {
      await step(pairs[0], reference, 'complete').expect(409);
      await step(pairs[0], reference, 'start', { otp: '0000' }).expect(409); // not arrived yet
      await step(pairs[1], reference, 'confirm').expect(404);
    });

    it('confirms, travels and arrives; the booking shows driver_reached', async () => {
      await step(pairs[0], reference, 'confirm').expect(200);
      await step(pairs[0], reference, 'en-route', {
        latitude: 13.05,
        longitude: 80.22,
      }).expect(200);
      const res = await step(pairs[0], reference, 'arrived', {
        latitude: 13.04,
        longitude: 80.23,
      }).expect(200);
      expect(res.body).toMatchObject({
        status: 'arrived',
        bookingStatus: 'driver_reached',
      });
      expect(res.body.events.map((e: any) => e.type)).toEqual([
        'assigned',
        'confirmed',
        'en_route',
        'arrived',
      ]);
    });

    it('starts only with the right code', async () => {
      const code = await startCode(reference);
      const wrong = code === '0000' ? '1111' : '0000';
      await step(pairs[0], reference, 'start', { otp: wrong }).expect(400);
      const after = await as(pairs[0].token)
        .get(`/api/v1/driver/trips/${reference}`)
        .expect(200);
      expect(after.body.startOtpAttemptsLeft).toBe(4);

      const res = await step(pairs[0], reference, 'start', {
        otp: code,
        odometerKm: 45_210,
      }).expect(200);
      expect(res.body).toMatchObject({
        status: 'started',
        bookingStatus: 'trip_started',
        startOdometerKm: 45_210,
      });
      expect(await startCode(reference)).toBeNull(); // no longer shown
      const [d] = await db
        .select({ a: drivers.availability })
        .from(drivers)
        .where(eq(drivers.id, pairs[0].driverId));
      expect(d.a).toBe('on_trip');
    });

    it('completes with distance and expenses', async () => {
      await step(pairs[0], reference, 'complete', {
        odometerKm: 45_000,
      }).expect(400);
      const res = await step(pairs[0], reference, 'complete', {
        odometerKm: 45_352,
        waitingMinutes: 20,
        toll: 120,
        parking: 50.5,
      }).expect(200);
      expect(res.body).toMatchObject({
        status: 'completed',
        bookingStatus: 'trip_completed',
        actualKm: 142,
        quotedKm: 140,
        toll: 120,
        parking: 50.5,
      });
      const [d] = await db
        .select({ a: drivers.availability })
        .from(drivers)
        .where(eq(drivers.id, pairs[0].driverId));
      expect(d.a).toBe('available');
      const mine = await as(customer)
        .get('/api/v1/bookings?filter=completed')
        .expect(200);
      expect(mine.body.map((b: any) => b.reference)).toContain(reference);
    });
  });

  describe('exceptions and Operations', () => {
    it('flags an exception for Operations, who resolve it', async () => {
      const { reference } = await assignedBooking(96);
      await step(pairs[0], reference, 'exception', {
        type: 'breakdown',
        note: 'Flat tyre',
      }).expect(200);
      const open = await as(ops)
        .get('/api/v1/admin/trips?openException=true')
        .expect(200);
      expect(open.body.map((t: any) => t.reference)).toEqual([reference]);
      await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/trip/resolve-exception`, {
          reason: 'Spare fitted',
        })
        .expect(200);
      const after = await as(ops)
        .get(`/api/v1/admin/bookings/${reference}/trip`)
        .expect(200);
      expect(after.body.hasOpenException).toBe(false);
      expect(after.body.events.map((e: any) => e.type)).toEqual(
        expect.arrayContaining(['exception:breakdown', 'exception_resolved']),
      );
    });

    it('locks the start after 5 wrong codes; Operations can start and complete', async () => {
      const { reference } = await assignedBooking(144);
      await step(pairs[0], reference, 'arrived').expect(200);
      const code = await startCode(reference);
      const wrong = code === '0000' ? '1111' : '0000';
      for (let i = 0; i < 5; i++)
        await step(pairs[0], reference, 'start', { otp: wrong }).expect(400);
      await step(pairs[0], reference, 'start', { otp: code }).expect(429);

      await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/trip/start`)
        .expect(400);
      await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/trip/start`, {
          reason: 'Customer confirmed by phone',
        })
        .expect(200);
      expect(await bookingStatus(reference)).toBe('trip_started');
      await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/trip/complete`, {
          reason: 'Driver phone dead',
          actualKm: 141,
        })
        .expect(200);
      expect(await bookingStatus(reference)).toBe('trip_completed');
    });

    it('resets the trip for a new driver on reassignment', async () => {
      const { reference, offerId } = await assignedBooking(192);
      await step(pairs[0], reference, 'confirm').expect(200);
      await as(vendorToken)
        .post(`/api/v1/vendor/offers/${offerId}/reassign`, {
          driverId: pairs[1].driverId,
          vehicleId: pairs[1].vehicleId,
          reason: 'Driver unwell',
        })
        .expect(200);
      await as(pairs[0].token)
        .get(`/api/v1/driver/trips/${reference}`)
        .expect(404);
      const now = await as(pairs[1].token)
        .get(`/api/v1/driver/trips/${reference}`)
        .expect(200);
      expect(now.body.status).toBe('assigned');
      expect(await startCode(reference)).toMatch(/^\d{4}$/);
    });

    it('cancels the trip when the customer cancels before it starts', async () => {
      const { reference } = await assignedBooking(240);
      await step(pairs[0], reference, 'arrived').expect(200);
      await as(customer)
        .post(`/api/v1/bookings/${reference}/cancel`)
        .expect(200);
      await as(pairs[0].token)
        .get(`/api/v1/driver/trips/${reference}`)
        .expect(404);
      const seen = await as(customer)
        .get(`/api/v1/bookings/${reference}`)
        .expect(200);
      expect(seen.body.trip).toBeNull();
    });
  });
});
