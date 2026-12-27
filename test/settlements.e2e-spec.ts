import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
  bookings,
  cities,
  cityServiceTypes,
  pricingRules,
  refunds,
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

describe('Vendor settlements (e2e)', () => {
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
  let finance: string;
  let finance2: string;
  let vendorId: string;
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
  const statusOf = async (reference: string) =>
    (
      await db
        .select({ s: bookings.status })
        .from(bookings)
        .where(eq(bookings.reference, reference))
    )[0].s;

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
    finance = await staff('+919000001103', 'finance');
    finance2 = await staff('+919000001104', 'finance');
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
    vendorId = vendor.id;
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

  let first: string;
  let second: string;
  let settlement: string;

  it('records what the vendor earns when each invoice is issued', async () => {
    first = await completedTrip(); // ₹1680 + GST, invoiced at once
    second = await completedTrip({
      odometerKm: 10_160,
      waitingMinutes: 45,
      toll: 120,
    });
    await pay(second); // balance; invoice follows
    expect(await statusOf(first)).toBe('invoice_generated');
    expect(await statusOf(second)).toBe('invoice_generated');

    const mine = await as(vendorToken)
      .get('/api/v1/vendor/earnings')
      .expect(200);
    const byRef = Object.fromEntries(
      mine.body.earnings.map((e: any) => [e.bookingReference, e]),
    );
    // 15% of the fare before GST; toll paid back in full
    expect(byRef[first]).toMatchObject({
      fare: 1680,
      commission: 252,
      reimbursements: 0,
      payout: 1428,
      status: 'pending',
    });
    expect(byRef[second]).toMatchObject({
      fare: 1890,
      commission: 283.5,
      reimbursements: 120,
      payout: 1726.5,
      status: 'pending',
    });
    expect(mine.body.totals).toMatchObject({ pending: 3154.5, settled: 0 });
  });

  it('collects pending earnings into a draft settlement', async () => {
    await as(ops).post('/api/v1/admin/settlements', { vendorId }).expect(403);
    const res = await as(finance)
      .post('/api/v1/admin/settlements', { vendorId })
      .expect(201);
    settlement = res.body.reference;
    expect(res.body).toMatchObject({
      reference: expect.stringMatching(/^STL-[A-Z0-9]{6}$/),
      status: 'draft',
      earningsCount: 2,
      payout: 3154.5,
      bank: { accountNumber: '123456789012', ifsc: 'SBIN0000123' },
    });
    expect(
      res.body.earnings.every((e: any) => e.status === 'in_settlement'),
    ).toBe(true);
    const again = await as(finance)
      .post('/api/v1/admin/settlements', { vendorId })
      .expect(409);
    expect(again.body.message).toBe('Nothing to settle for this vendor');
  });

  it('needs a second person to approve', async () => {
    const own = await as(finance)
      .post(`/api/v1/admin/settlements/${settlement}/approve`)
      .expect(403);
    expect(own.body.message).toBe(
      'Someone other than its creator must approve a settlement',
    );
    await as(finance)
      .post(`/api/v1/admin/settlements/${settlement}/paid`, {
        paymentReference: 'UTR1',
      })
      .expect(409);
    const ok = await as(finance2)
      .post(`/api/v1/admin/settlements/${settlement}/approve`)
      .expect(200);
    expect(ok.body.status).toBe('approved');
  });

  it('marks it paid with the bank reference and settles the bookings', async () => {
    await as(finance2)
      .post(`/api/v1/admin/settlements/${settlement}/paid`, {})
      .expect(400);
    const res = await as(finance2)
      .post(`/api/v1/admin/settlements/${settlement}/paid`, {
        paymentReference: 'SBIN0123456789',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'paid',
      paymentReference: 'SBIN0123456789',
    });
    expect(await statusOf(first)).toBe('settled');
    expect(await statusOf(second)).toBe('settled');
    await as(finance)
      .post(`/api/v1/admin/settlements/${settlement}/cancel`, { reason: 'x' })
      .expect(409);
  });

  it('shows the vendor its settlements, with the account number masked', async () => {
    const list = await as(vendorToken)
      .get('/api/v1/vendor/settlements')
      .expect(200);
    expect(list.body).toHaveLength(1);
    const one = await as(vendorToken)
      .get(`/api/v1/vendor/settlements/${settlement}`)
      .expect(200);
    expect(one.body).toMatchObject({
      status: 'paid',
      payout: 3154.5,
      bank: { accountNumber: 'XXXX9012' },
    });
    expect(one.body.earnings).toHaveLength(2);
    const mine = await as(vendorToken)
      .get('/api/v1/vendor/earnings')
      .expect(200);
    expect(mine.body.totals).toMatchObject({ pending: 0, settled: 3154.5 });
    await as(customer).get('/api/v1/vendor/settlements').expect(403);
  });

  it('holds earnings without commercial terms until terms exist; cancelling returns them', async () => {
    await db
      .update(vendorCommercialTerms)
      .set({ effectiveUntil: new Date() })
      .where(eq(vendorCommercialTerms.vendorId, vendorId));
    const third = await completedTrip();
    const held = await as(finance)
      .get(`/api/v1/admin/vendor-earnings?vendorId=${vendorId}&status=on_hold`)
      .expect(200);
    expect(held.body).toHaveLength(1);
    expect(held.body[0]).toMatchObject({ bookingReference: third, payout: 0 });
    await as(finance)
      .post('/api/v1/admin/settlements', { vendorId })
      .expect(409);

    await db
      .insert(vendorCommercialTerms)
      .values({ vendorId, model: 'fixed_payout', fixedPayoutPaise: 150_000 });
    const res = await as(finance)
      .post('/api/v1/admin/settlements', { vendorId })
      .expect(201);
    expect(res.body).toMatchObject({ earningsCount: 1, payout: 1500 });
    const cancelled = await as(finance)
      .post(`/api/v1/admin/settlements/${res.body.reference}/cancel`, {
        reason: 'Bank details changed',
      })
      .expect(200);
    expect(cancelled.body.status).toBe('cancelled');
    const pending = await as(finance)
      .get(`/api/v1/admin/vendor-earnings?vendorId=${vendorId}&status=pending`)
      .expect(200);
    expect(pending.body).toHaveLength(1);
    expect(pending.body[0]).toMatchObject({
      bookingReference: third,
      payout: 1500,
      settlementReference: null,
    });
    expect(await statusOf(third)).toBe('invoice_generated');
  });

  it('lists settlements for Finance', async () => {
    const all = await as(finance).get('/api/v1/admin/settlements').expect(200);
    expect(all.body.map((s: any) => s.status).sort()).toEqual([
      'cancelled',
      'paid',
    ]);
    const paid = await as(finance)
      .get('/api/v1/admin/settlements?status=paid')
      .expect(200);
    expect(paid.body).toHaveLength(1);
    await as(finance).get('/api/v1/admin/settlements?status=nope').expect(400);
  });
});
