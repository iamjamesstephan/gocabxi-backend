import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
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
  supportTickets,
  trips,
  tripRatings,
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

describe('Trip ratings (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let chennai: string;
  let sedan: string;
  let customer: string;
  let other: string;
  let superAdmin: string;
  let agent: string;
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
    put: (url: string, body: object = {}) =>
      http().put(url).set('Authorization', `Bearer ${token}`).send(body),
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
  const completedTrip = async (
    actual: {
      odometerKm?: number;
      waitingMinutes?: number;
      toll?: number;
    } = {},
  ) => {
    hours += 48;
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
    await as(vendorToken)
      .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, {
        driverId: pair.driverId,
        vehicleId: pair.vehicleId,
      })
      .expect(200);
    await as(pair.token)
      .post(`/api/v1/driver/trips/${reference}/arrived`)
      .expect(200);
    const code = (
      await as(customer).get(`/api/v1/bookings/${reference}`).expect(200)
    ).body.trip.startOtp;
    await as(pair.token)
      .post(`/api/v1/driver/trips/${reference}/start`, {
        otp: code,
        odometerKm: 10_000,
      })
      .expect(200);
    await as(pair.token)
      .post(`/api/v1/driver/trips/${reference}/complete`, {
        odometerKm: actual.odometerKm ?? 10_140,
        waitingMinutes: actual.waitingMinutes,
        toll: actual.toll,
      })
      .expect(200);
    return reference;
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
    agent = await staff('+919000001105', 'customer_support');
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

  let good: string;
  let bad: string;

  it('lists the aspects and tags the rating screen offers', async () => {
    const res = await as(customer).get('/api/v1/ratings/options').expect(200);
    expect(res.body.aspects.map((a: any) => a.key)).toEqual([
      'driver_behaviour',
      'punctuality',
      'driving',
      'cleanliness',
      'value',
    ]);
    expect(res.body.tags).toContainEqual({
      key: 'on_time',
      label: 'On time',
      tone: 'positive',
    });
    expect(res.body.windowDays).toBe(14);
  });

  it('rates only a completed trip', async () => {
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
        pickupAt: new Date(Date.now() + 500 * 3_600_000).toISOString(),
      })
      .expect(201);
    const pending = (
      await as(customer)
        .post('/api/v1/bookings', {
          quoteId: quote.body.id,
          vehicleCategoryId: sedan,
        })
        .expect(201)
    ).body.reference;
    const view = await as(customer)
      .get(`/api/v1/bookings/${pending}/rating`)
      .expect(200);
    expect(view.body).toMatchObject({ canRate: false, rating: null });
    const res = await as(customer)
      .put(`/api/v1/bookings/${pending}/rating`, { stars: 5 })
      .expect(409);
    expect(res.body.code).toBe('TRIP_NOT_COMPLETED');
  });

  it('records structured feedback, and lets the customer change it', async () => {
    good = await completedTrip();
    const before = await as(customer)
      .get(`/api/v1/bookings/${good}/rating`)
      .expect(200);
    expect(before.body).toMatchObject({ canRate: true, rating: null });
    const res = await as(customer)
      .put(`/api/v1/bookings/${good}/rating`, {
        stars: 5,
        aspects: { punctuality: 5, cleanliness: 4 },
        tags: ['on_time', 'clean_car'],
        comment: 'Very polite, smooth drive',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      stars: 5,
      aspects: { punctuality: 5, cleanliness: 4 },
      tags: ['on_time', 'clean_car'],
      comment: 'Very polite, smooth drive',
      followUp: false,
    });
    await as(customer)
      .put(`/api/v1/bookings/${good}/rating`, { stars: 4, tags: ['on_time'] })
      .expect(200);
    const rows = await db.select().from(tripRatings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stars: 4,
      tags: ['on_time'],
      driverId: pair.driverId,
      vehicleId: pair.vehicleId,
    });
    await as(other)
      .put(`/api/v1/bookings/${good}/rating`, { stars: 1 })
      .expect(404);
  });

  it('refuses ratings outside 1–5 and unknown tags', async () => {
    await as(customer)
      .put(`/api/v1/bookings/${good}/rating`, { stars: 6 })
      .expect(400);
    const tag = await as(customer)
      .put(`/api/v1/bookings/${good}/rating`, { stars: 4, tags: ['amazing'] })
      .expect(400);
    expect(tag.body.code).toBe('UNKNOWN_RATING_TAG');
    const aspect = await as(customer)
      .put(`/api/v1/bookings/${good}/rating`, {
        stars: 4,
        aspects: { music: 3 },
      })
      .expect(400);
    expect(aspect.body.code).toBe('UNKNOWN_RATING_ASPECT');
  });

  it('opens a high-priority support ticket for a low rating, once', async () => {
    bad = await completedTrip();
    const res = await as(customer)
      .put(`/api/v1/bookings/${bad}/rating`, {
        stars: 2,
        tags: ['late', 'rude'],
        comment: 'Driver was 40 minutes late',
      })
      .expect(200);
    expect(res.body.followUp).toBe(true);
    await as(customer)
      .put(`/api/v1/bookings/${bad}/rating`, { stars: 1, tags: ['late'] })
      .expect(200);
    const tickets = await db.select().from(supportTickets);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      priority: 'high',
      raisedVia: 'customer',
      subject: `2★ rating for ${bad}`,
    });
    const mine = await as(customer).get('/api/v1/support/tickets').expect(200);
    expect(mine.body).toHaveLength(1);
  });

  it("shows the driver their performance without customers' names", async () => {
    const res = await as(pair.token)
      .get('/api/v1/driver/performance')
      .expect(200);
    expect(res.body.trips).toMatchObject({
      assigned: 2,
      completed: 2,
      cancelled: 0,
      completionRate: 100,
      onTimeRate: 100,
      km: 280,
      incidents: 0,
    });
    expect(res.body.rating).toEqual({
      average: 2.5,
      ratings: 2,
      distribution: { 1: 1, 2: 0, 3: 0, 4: 1, 5: 0 },
    });
    expect(res.body.recent).toHaveLength(2);
    expect(JSON.stringify(res.body)).not.toContain('Ravi');
    await as(customer).get('/api/v1/driver/performance').expect(404);
  });

  it('shows the vendor its drivers’ ratings, and fills the reports', async () => {
    const res = await as(vendorToken).get('/api/v1/vendor/ratings').expect(200);
    expect(res.body).toMatchObject({ average: 2.5, ratings: 2 });
    expect(res.body.drivers).toEqual([
      {
        driverId: pair.driverId,
        name: 'Driver',
        average: 2.5,
        ratings: 2,
        lowRatings: 1,
      },
    ]);
    const dash = await as(vendorToken)
      .get('/api/v1/vendor/dashboard')
      .expect(200);
    expect(dash.body.performance).toMatchObject({ rating: 2.5, ratings: 2 });
    const report = await as(superAdmin)
      .get('/api/v1/admin/reports/drivers')
      .expect(200);
    expect(report.body.rows[0]).toMatchObject({
      driver: 'Driver',
      rating: 2.5,
      ratings: 2,
    });
    const vendorsReport = await as(superAdmin)
      .get('/api/v1/admin/reports/vendors')
      .expect(200);
    expect(vendorsReport.body.rows[0]).toMatchObject({
      rating: 2.5,
      ratings: 2,
    });
  });

  it('lets Support find low ratings and hide unfair ones from the averages', async () => {
    await as(vendorToken).get('/api/v1/admin/ratings').expect(403);
    const low = await as(agent)
      .get('/api/v1/admin/ratings?maxStars=2')
      .expect(200);
    expect(low.body).toHaveLength(1);
    expect(low.body[0]).toMatchObject({
      reference: bad,
      stars: 1,
      customer: 'Ravi Kumar',
      driver: 'Driver',
      vendor: 'Sri Travels',
      supportTicket: expect.stringMatching(/^TKT-/),
      hidden: null,
    });
    const id = low.body[0].id;
    await as(agent).post(`/api/v1/admin/ratings/${id}/hide`, {}).expect(400);
    const hidden = await as(agent)
      .post(`/api/v1/admin/ratings/${id}/hide`, {
        reason: 'Traffic jam, not the driver',
      })
      .expect(200);
    expect(hidden.body.hidden).toMatchObject({
      reason: 'Traffic jam, not the driver',
    });
    const again = await as(agent)
      .post(`/api/v1/admin/ratings/${id}/hide`, { reason: 'x' })
      .expect(409);
    expect(again.body.code).toBe('RATING_ALREADY_HIDDEN');

    const perf = await as(pair.token)
      .get('/api/v1/driver/performance')
      .expect(200);
    expect(perf.body.rating).toMatchObject({ average: 4, ratings: 1 });
    const edit = await as(customer)
      .put(`/api/v1/bookings/${bad}/rating`, { stars: 1 })
      .expect(409);
    expect(edit.body.code).toBe('RATING_HIDDEN');
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'ratings.hide'));
    expect(audit).toMatchObject({
      entityId: id,
      reason: 'Traffic jam, not the driver',
    });

    await as(agent).post(`/api/v1/admin/ratings/${id}/restore`).expect(200);
    const restored = await as(pair.token)
      .get('/api/v1/driver/performance')
      .expect(200);
    expect(restored.body.rating.ratings).toBe(2);
  });

  it('closes rating 14 days after the trip', async () => {
    await db
      .update(trips)
      .set({ completedAt: new Date(Date.now() - 15 * 86_400_000) })
      .where(eq(trips.driverId, pair.driverId));
    const res = await as(customer)
      .put(`/api/v1/bookings/${good}/rating`, { stars: 5 })
      .expect(409);
    expect(res.body.code).toBe('RATING_WINDOW_CLOSED');
    const view = await as(customer)
      .get(`/api/v1/bookings/${good}/rating`)
      .expect(200);
    expect(view.body).toMatchObject({ canRate: false, rating: { stars: 4 } });
  });
});
