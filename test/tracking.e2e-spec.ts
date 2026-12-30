import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  cities,
  cityServiceTypes,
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
  vendorCommercialTerms,
  tripLocations,
  trips,
} from '../src/database/schema.js';
import { DistanceService } from '../src/maps/distance.service.js';
import { RazorpayClient } from '../src/payments/razorpay.client.js';
import { istDate } from '../src/quotes/trip-days.js';
import { TrackingService } from '../src/tracking/tracking.service.js';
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
  async createRefund(input: { gatewayPaymentId: string; amountPaise: number }) {
    return {
      id: `rfnd_${++this.n}`,
      payment_id: input.gatewayPaymentId,
      amount: input.amountPaise,
      status: 'processed' as const,
    };
  },
  async listRefunds() {
    return [];
  },
};

describe('Live tracking (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let chennai: string;
  let sedan: string;
  let customer: string;
  let other: string;
  let superAdmin: string;
  let ops: string;
  let support: string;
  let vendorToken: string;
  let pair: { driverId: string; vehicleId: string; token: string };
  let hours = 24;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) =>
      http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) =>
      http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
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
  const pay = async (reference: string) => {
    const order = await as(customer)
      .post(`/api/v1/bookings/${reference}/payments`)
      .expect(201);
    const paymentId = `pay_${order.body.orderId}`;
    await as(customer)
      .post('/api/v1/payments/verify', {
        razorpayOrderId: order.body.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: createHmac('sha256', KEY_SECRET)
          .update(`${order.body.orderId}|${paymentId}`)
          .digest('hex'),
      })
      .expect(200);
    return order.body;
  };

  /** Books, pays, dispatches and runs a 140 km quoted trip to completion. */
  const assignedTrip = async () => {
    hours += 48;
    const quote = await http()
      .post('/api/v1/quotes')
      .send({
        serviceType: 'one_way',
        pickup: {
          address: 'T Nagar',
          latitude: 13.0418,
          longitude: 80.2341,
          cityId: chennai,
        },
        drop: {
          address: 'Chennai Airport',
          latitude: 12.9941,
          longitude: 80.1709,
        },
        pickupAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
      })
      .expect(201);
    const booking = await as(customer)
      .post('/api/v1/bookings', {
        quoteId: quote.body.id,
        vehicleCategoryId: sedan,
      })
      .expect(201);
    const reference = booking.body.reference as string;
    await pay(reference);
    const offers = await as(vendorToken)
      .get('/api/v1/vendor/offers?status=offered')
      .expect(200);
    const offer = offers.body.find(
      (o: any) => o.booking.reference === reference,
    );
    await as(vendorToken)
      .post(`/api/v1/vendor/offers/${offer.offerId}/accept`)
      .expect(200);
    return { reference, offerId: offer.offerId as string };
  };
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
    // ₹12/km; waiting free 30 min then ₹2/min; toll billed at actual.
    await db.insert(pricingRules).values({
      name: 'Sedan one way',
      serviceTypeId: oneWay,
      vehicleCategoryId: sedan,
      method: 'per_km',
      perKmPaise: 1_200,
      waitingFreeMinutes: 30,
      waitingPerMinutePaise: 200,
      tollPolicy: 'actual',
    });
    superAdmin = await staff('+919000001101', 'super_admin');
    ops = await staff('+919000001102', 'operations_executive');
    support = await staff('+919000001105', 'customer_support');
    customer = await otpSignIn('+919000001110', 'Ravi Kumar');
    other = await otpSignIn('+919000001111', 'Meena');

    const ownerMobile = '+919000001120';
    const [owner] = await db
      .insert(users)
      .values({ fullName: 'Owner', mobile: ownerMobile })
      .returning({ id: users.id });
    const [vendor] = await db
      .insert(vendors)
      .values({
        code: 'VND-BILL01',
        displayName: 'Sri Travels',
        contactName: 'Owner',
        mobile: ownerMobile,
        status: 'active',
        approvedAt: new Date(),
        bank: {
          accountHolderName: 'Sri Travels',
          bankName: 'SBI',
          accountNumber: '123456789012',
          ifsc: 'SBIN0000123',
        },
      })
      .returning({ id: vendors.id });
    await db.insert(vendorCommercialTerms).values({
      vendorId: vendor.id,
      model: 'commission',
      commissionBp: 1500,
      effectiveFrom: new Date(Date.now() - 86_400_000),
    });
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
    const driverMobile = '+919000001130';
    const driver = await as(vendorToken)
      .post('/api/v1/vendor/drivers', {
        fullName: 'Driver',
        mobile: driverMobile,
        licenseNumber: 'TN0120110001100',
        licenseCategory: 'LMV-TR',
        licenseExpiry: FUTURE,
      })
      .expect(201);
    const vehicle = await as(vendorToken)
      .post('/api/v1/vendor/vehicles', {
        registrationNumber: 'TN01AB1100',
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
    await as(superAdmin)
      .post(`/api/v1/admin/drivers/${driver.body.id}/approve`)
      .expect(200);
    await as(superAdmin)
      .post(`/api/v1/admin/vehicles/${vehicle.body.id}/approve`)
      .expect(200);
    await as(vendorToken)
      .post(`/api/v1/vendor/drivers/${driver.body.id}/vehicles`, {
        vehicleId: vehicle.body.id,
      })
      .expect(200);
    pair = {
      driverId: driver.body.id,
      vehicleId: vehicle.body.id,
      token: await otpSignIn(driverMobile),
    };
    await as(superAdmin)
      .patch('/api/v1/admin/settings', {
        companyLegalName: 'GoCabxi Private Limited',
        companyGstin: '33ABCDE1234F1Z5',
        companyAddress: 'Chennai',
        companyState: 'Tamil Nadu',
      })
      .expect(200);
  });

  afterAll(async () => {
    await close();
  });

  const send = (reference: string, points: object[]) =>
    as(pair.token).post(`/api/v1/driver/trips/${reference}/location`, {
      points,
    });
  const ago = (min: number) =>
    new Date(Date.now() - min * 60_000).toISOString();
  let ref: string;

  it('shows nothing about the driver before one is assigned', async () => {
    const { reference, offerId } = await assignedTrip();
    ref = reference;
    const res = await as(customer)
      .get(`/api/v1/bookings/${ref}/tracking`)
      .expect(200);
    expect(res.body).toMatchObject({
      driver: null,
      vehicle: null,
      tracking: false,
      location: null,
    });
    await as(vendorToken)
      .post(`/api/v1/vendor/offers/${offerId}/assign`, {
        driverId: pair.driverId,
        vehicleId: pair.vehicleId,
      })
      .expect(200);
    const assigned = await as(customer)
      .get(`/api/v1/bookings/${ref}/tracking`)
      .expect(200);
    expect(assigned.body).toMatchObject({
      tripStatus: 'assigned',
      driver: { name: expect.any(String), mobile: expect.any(String) },
      vehicle: { registrationNumber: expect.any(String) },
      tracking: false,
    });
  });

  it('records location only once the driver sets off', async () => {
    const early = await send(ref, [{ latitude: 13.1, longitude: 80.3 }]).expect(
      409,
    );
    expect(early.body.code).toBe('TRACKING_NOT_ACTIVE');
    await as(pair.token)
      .post(`/api/v1/driver/trips/${ref}/en-route`)
      .expect(200);
    // A batch kept while offline, sent out of order.
    const res = await send(ref, [
      {
        latitude: 13.08,
        longitude: 80.27,
        recordedAt: ago(1),
        speed: 30,
        heading: 200,
      },
      { latitude: 13.1, longitude: 80.3, recordedAt: ago(3) },
      { latitude: 13.0, longitude: 80.0, recordedAt: ago(60 * 30) }, // a day old
    ]).expect(200);
    expect(res.body).toEqual({ recorded: 2, skipped: 1 });
    const future = await send(ref, [
      {
        latitude: 13.1,
        longitude: 80.3,
        recordedAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    ]).expect(400);
    expect(future.body.code).toBe('LOCATION_IN_FUTURE');
    await send(ref, [{ latitude: 95, longitude: 80 }]).expect(400);
    // Someone else's trip.
    const stranger = await as(other)
      .post(`/api/v1/driver/trips/${ref}/location`, {
        points: [{ latitude: 13, longitude: 80 }],
      })
      .expect(404);
    expect(stranger.body.code).toBe('TRIP_NOT_FOUND');
  });

  it('shows the customer the car and the time to pickup', async () => {
    const res = await as(customer)
      .get(`/api/v1/bookings/${ref}/tracking`)
      .expect(200);
    expect(res.body).toMatchObject({
      tripStatus: 'en_route',
      tracking: true,
      stale: false,
      location: { latitude: 13.08, longitude: 80.27, speed: 30, heading: 200 },
      eta: { to: 'pickup', minutes: expect.any(Number) },
    });
    expect(res.body.eta.minutes).toBeGreaterThanOrEqual(10);
    await as(other).get(`/api/v1/bookings/${ref}/tracking`).expect(404);
  });

  it('flags a car whose signal is lost', async () => {
    await db
      .update(trips)
      .set({ lastLocationAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(trips.driverId, pair.driverId));
    const res = await as(customer)
      .get(`/api/v1/bookings/${ref}/tracking`)
      .expect(200);
    expect(res.body.stale).toBe(true);
    const live = await as(ops).get('/api/v1/admin/tracking/live').expect(200);
    expect(live.body).toMatchObject({ total: 1, noSignal: 1 });
    await send(ref, [
      { latitude: 13.05, longitude: 80.24, recordedAt: ago(0.8) },
    ]).expect(200);
  });

  it('gives Operations and the vendor a live map', async () => {
    const live = await as(ops).get('/api/v1/admin/tracking/live').expect(200);
    expect(live.body).toMatchObject({ total: 1, noSignal: 0 });
    expect(live.body.trips[0]).toMatchObject({
      reference: ref,
      tripStatus: 'en_route',
      vendor: 'Sri Travels',
      pickup: 'T Nagar',
      drop: 'Chennai Airport',
      location: { latitude: 13.05, longitude: 80.24 },
    });
    const own = await as(vendorToken)
      .get('/api/v1/vendor/tracking/live')
      .expect(200);
    expect(own.body.trips.map((t: any) => t.reference)).toEqual([ref]);
    const vendorOnStaff = await as(vendorToken)
      .get('/api/v1/admin/tracking/live')
      .expect(403);
    expect(vendorOnStaff.body.code).toBe('STAFF_ONLY');
    const staffOnVendor = await as(ops)
      .get('/api/v1/vendor/tracking/live')
      .expect(403);
    expect(staffOnVendor.body.code).toBe('VENDOR_ONLY');
    await as(customer).get('/api/v1/admin/tracking/live').expect(403);
  });

  it('shows the time to the drop during the trip, and hides the car after', async () => {
    await as(pair.token)
      .post(`/api/v1/driver/trips/${ref}/arrived`)
      .expect(200);
    await send(ref, [
      { latitude: 13.0418, longitude: 80.2341, recordedAt: ago(0.5) },
    ]).expect(200);
    const arrived = await as(customer)
      .get(`/api/v1/bookings/${ref}/tracking`)
      .expect(200);
    expect(arrived.body).toMatchObject({
      tripStatus: 'arrived',
      eta: null,
      tracking: true,
    });
    const code = (await as(customer).get(`/api/v1/bookings/${ref}`).expect(200))
      .body.trip.startOtp;
    await as(pair.token)
      .post(`/api/v1/driver/trips/${ref}/start`, {
        otp: code,
        odometerKm: 10_000,
      })
      .expect(200);
    // T Nagar → airport (8.7 km straight) in 4 fixes; one is a GPS jump.
    await send(ref, [
      { latitude: 13.0418, longitude: 80.2341, recordedAt: ago(0.4) },
      { latitude: 13.5, longitude: 80.2341, recordedAt: ago(0.35) },
      { latitude: 13.018, longitude: 80.2025, recordedAt: ago(0.3) },
      { latitude: 12.9941, longitude: 80.1709, recordedAt: ago(0.2) },
    ]).expect(200);
    const during = await as(customer)
      .get(`/api/v1/bookings/${ref}/tracking`)
      .expect(200);
    expect(during.body).toMatchObject({
      tripStatus: 'started',
      eta: { to: 'drop', minutes: 1 },
    });

    await as(pair.token)
      .post(`/api/v1/driver/trips/${ref}/complete`, { odometerKm: 10_012 })
      .expect(200);
    const after = await as(customer)
      .get(`/api/v1/bookings/${ref}/tracking`)
      .expect(200);
    expect(after.body).toMatchObject({
      tripStatus: 'completed',
      tracking: false,
      location: null,
    });
    const late = await send(ref, [{ latitude: 13, longitude: 80 }]).expect(409);
    expect(late.body.code).toBe('TRACKING_NOT_ACTIVE');
  });

  it('keeps the path for support and the vendor, with the GPS distance', async () => {
    // The drive took minutes, not seconds: space the trip's fixes 4 minutes apart.
    const onTrip = await db
      .select()
      .from(tripLocations)
      .where(eq(tripLocations.stage, 'started'))
      .orderBy(asc(tripLocations.recordedAt));
    for (const [i, p] of onTrip.entries()) {
      await db
        .update(tripLocations)
        .set({
          recordedAt: new Date(Date.now() - (onTrip.length - i) * 4 * 60_000),
        })
        .where(eq(tripLocations.id, p.id));
    }
    const res = await as(support)
      .get(`/api/v1/admin/bookings/${ref}/tracking`)
      .expect(200);
    expect(res.body).toMatchObject({
      tripStatus: 'completed',
      tracking: false,
      reportedKm: 12,
      location: { latitude: 12.9941, longitude: 80.1709 },
    });
    expect(res.body.gpsKm).toBeGreaterThan(8);
    expect(res.body.gpsKm).toBeLessThan(10);
    const stages: Record<string, number> = {};
    for (const p of res.body.path) stages[p.stage] = (stages[p.stage] ?? 0) + 1;
    expect(stages).toEqual({ en_route: 3, arrived: 1, started: 4 });
    const vendor = await as(vendorToken)
      .get(`/api/v1/vendor/bookings/${ref}/tracking`)
      .expect(200);
    expect(vendor.body.path).toHaveLength(8);
  });

  it('deletes points after 90 days', async () => {
    const tracking = app.get(TrackingService);
    expect(
      await tracking.deleteOld(new Date(Date.now() + 89 * 86_400_000)),
    ).toBe(0);
    expect(
      await tracking.deleteOld(new Date(Date.now() + 91 * 86_400_000)),
    ).toBe(8);
    expect(await db.select().from(tripLocations)).toHaveLength(0);
  });

  it('keeps vendor accounts out of every admin route', async () => {
    for (const url of [
      '/api/v1/admin/trips',
      `/api/v1/admin/bookings/${ref}/trip`,
      '/api/v1/admin/bookings',
      '/api/v1/admin/drivers',
      '/api/v1/admin/vehicles',
      '/api/v1/admin/invoices',
      '/api/v1/admin/support/tickets',
      '/api/v1/admin/dispatch/queue',
    ]) {
      const res = await as(vendorToken).get(url);
      expect([url, res.status, res.body.code]).toEqual([
        url,
        403,
        'STAFF_ONLY',
      ]);
    }
    // A write the vendor role holds the permission for (support.create).
    const write = await as(vendorToken)
      .post('/api/v1/admin/support/tickets', { subject: 'x' })
      .expect(403);
    expect(write.body.code).toBe('STAFF_ONLY');
    // Their own portal still works, and staff keep the admin panel.
    await as(vendorToken).get('/api/v1/vendor/offers').expect(200);
    await as(ops).get('/api/v1/admin/trips').expect(200);
    await as(superAdmin).get('/api/v1/admin/drivers').expect(200);
    // A customer has no admin permissions at all.
    const customerRes = await as(customer)
      .get('/api/v1/admin/trips')
      .expect(403);
    expect(customerRes.body.code).toBe('FORBIDDEN');
  });
});
