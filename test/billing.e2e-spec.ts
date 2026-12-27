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

describe('Final fare and invoices (e2e)', () => {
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
  });

  afterAll(async () => {
    await close();
  });

  describe('a trip that matched the booking', () => {
    let reference: string;

    it('keeps the booked fare and waits for the company details to invoice', async () => {
      reference = await completedTrip({ odometerKm: 10_143 }); // 3 km over: within the 5 km tolerance
      const fare = await as(customer)
        .get(`/api/v1/bookings/${reference}/final-fare`)
        .expect(200);
      // 140 km × ₹12 = 1680 + 5% = 1764
      expect(fare.body).toMatchObject({
        bookedTotal: 1764,
        extras: [],
        total: 1764,
        paid: 1764,
        balanceDue: 0,
        invoiceNumber: null,
      });
      expect(await statusOf(reference)).toBe('trip_completed');
      const why = await as(superAdmin)
        .post(`/api/v1/admin/bookings/${reference}/invoice`)
        .expect(409);
      expect(why.body.message).toBe(
        'Set the company legal name, GSTIN and state in settings first',
      );
    });

    it('issues a GST invoice with CGST and SGST once the company is set', async () => {
      await as(superAdmin)
        .patch('/api/v1/admin/settings', {
          companyLegalName: 'GoCabxi Private Limited',
          companyGstin: '33ABCDE1234F1Z5',
          companyAddress: '12, Anna Salai, Chennai 600002',
          companyState: 'Tamil Nadu',
        })
        .expect(200);
      const res = await as(finance)
        .post(`/api/v1/admin/bookings/${reference}/invoice`)
        .expect(200);
      expect(res.body).toMatchObject({
        number: expect.stringMatching(/^GCX\/\d{4}\/000001$/),
        placeOfSupply: 'Tamil Nadu',
        interState: false,
        sac: '996412',
        taxableValue: 1680,
        gstRatePercent: 5,
        cgst: 42,
        sgst: 42,
        igst: 0,
        total: 1764,
        paid: 1764,
        customer: { name: 'Ravi Kumar', mobile: '+919000001110' },
      });
      expect(await statusOf(reference)).toBe('invoice_generated');
    });

    it('shows the invoice to its customer only, as data and a printable page', async () => {
      const json = await as(customer)
        .get(`/api/v1/bookings/${reference}/invoice`)
        .expect(200);
      const page = await as(customer)
        .get(`/api/v1/bookings/${reference}/invoice.html`)
        .expect(200);
      expect(page.headers['content-type']).toMatch(/text\/html/);
      expect(page.text).toContain(json.body.number);
      expect(page.text).toContain('CGST @ 2.5%');
      await as(other).get(`/api/v1/bookings/${reference}/invoice`).expect(404);
    });

    it('refuses changes after invoicing', async () => {
      const res = await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/final-fare`, {
          adjustment: -10,
          reason: 'Late',
        })
        .expect(409);
      expect(res.body.message).toBe(
        'The invoice is already issued; corrections need a credit note',
      );
    });
  });

  describe('a trip with extras', () => {
    let reference: string;

    it('adds extra km, waiting and toll, and asks for the balance', async () => {
      reference = await completedTrip({
        odometerKm: 10_160,
        waitingMinutes: 45,
        toll: 120,
      });
      const fare = await as(customer)
        .get(`/api/v1/bookings/${reference}/final-fare`)
        .expect(200);
      // 20 km over − 5 tolerance = 15 × ₹12 = 180; 15 min × ₹2 = 30; GST 5% of 210 = 10.50; toll 120 at cost
      expect(fare.body.extras).toEqual([
        {
          code: 'extra_km',
          label: 'Extra KM (15 km)',
          amount: 180,
          taxable: true,
        },
        {
          code: 'waiting',
          label: 'Waiting (15 min)',
          amount: 30,
          taxable: true,
        },
        {
          code: 'toll',
          label: 'Toll (at actual)',
          amount: 120,
          taxable: false,
        },
      ]);
      expect(fare.body).toMatchObject({
        extrasTax: 10.5,
        total: 2104.5,
        paid: 1764,
        balanceDue: 340.5,
        invoiceNumber: null,
      });
    });

    it('collects the balance and then issues the invoice automatically', async () => {
      const order = await pay(reference);
      expect(order).toMatchObject({ amount: 340.5, purpose: 'balance' });
      expect(await statusOf(reference)).toBe('invoice_generated');
      const invoice = await as(customer)
        .get(`/api/v1/bookings/${reference}/invoice`)
        .expect(200);
      expect(invoice.body).toMatchObject({
        number: expect.stringMatching(/\/000002$/),
        taxableValue: 1890, // 1680 + 180 + 30
        nonTaxable: 120,
        cgst: 47.25,
        sgst: 47.25,
        total: 2104.5,
        paid: 2104.5,
      });
      expect(invoice.body.lines.map((l: any) => l.description)).toContain(
        'Toll (at actual)',
      );
      await as(customer)
        .post(`/api/v1/bookings/${reference}/payments`)
        .expect(409);
    });
  });

  describe('Operations adjustments', () => {
    it('waives extras with a reason, audited', async () => {
      const reference = await completedTrip({
        odometerKm: 10_160,
        waitingMinutes: 45,
        toll: 120,
      });
      await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/final-fare`, {
          waive: ['extra_km'],
        })
        .expect(400);
      const res = await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/final-fare`, {
          waive: ['extra_km', 'toll'],
          reason: 'Detour was our fault',
        })
        .expect(200);
      // waiting 30 + 5% = 31.50 still due
      expect(res.body).toMatchObject({
        total: 1795.5,
        balanceDue: 31.5,
        waived: ['extra_km', 'toll'],
      });
      const [entry] = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'pricing.edit'));
      expect(entry).toMatchObject({ reason: 'Detour was our fault' });
    });

    it('refunds an over-payment after a reduction, then invoices', async () => {
      // Not invoiced yet: extras are due. (A trip with nothing due is
      // invoiced on completion and can no longer be adjusted.)
      const reference = await completedTrip({
        odometerKm: 10_160,
        waitingMinutes: 45,
        toll: 120,
      });
      const res = await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/final-fare`, {
          waive: ['extra_km', 'waiting', 'toll'],
          adjustment: -100,
          reason: 'AC not working',
        })
        .expect(200);
      // −100 − 5% = −105
      expect(res.body).toMatchObject({
        total: 1659,
        paid: 1659,
        balanceDue: 0,
      });
      const [b] = await db
        .select({ id: bookings.id })
        .from(bookings)
        .where(eq(bookings.reference, reference));
      const [refund] = await db
        .select()
        .from(refunds)
        .where(eq(refunds.bookingId, b.id));
      expect(refund).toMatchObject({
        amountPaise: 10_500,
        status: 'processed',
      });
      expect(await statusOf(reference)).toBe('invoice_generated');
    });
  });

  describe('staff views and permissions', () => {
    it('lists invoices and finds one by number', async () => {
      const list = await as(finance).get('/api/v1/admin/invoices').expect(200);
      expect(list.body.length).toBeGreaterThanOrEqual(3);
      const number = list.body[0].number as string;
      const one = await as(finance)
        .get(`/api/v1/admin/invoices/${encodeURIComponent(number)}`)
        .expect(200);
      expect(one.body.number).toBe(number);
      await as(ops).get('/api/v1/admin/invoices').expect(403);
      await as(customer).get('/api/v1/admin/invoices').expect(403);
    });
  });
});
