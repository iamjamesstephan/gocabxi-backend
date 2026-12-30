import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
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
  invoices,
  vendorEarnings,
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

describe('Credit notes (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let chennai: string;
  let sedan: string;
  let customer: string;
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

  const invoiceOf = async (reference: string) => {
    const [row] = await db
      .select({ invoice: invoices })
      .from(invoices)
      .innerJoin(bookings, eq(bookings.id, invoices.bookingId))
      .where(eq(bookings.reference, reference));
    return row.invoice;
  };
  const url = (number: string) =>
    `/api/v1/admin/invoices/${encodeURIComponent(number)}/credit-notes`;
  let ref: string;
  let number: string;

  it('credits part of the fare with GST, and refunds the customer', async () => {
    ref = await completedTrip();
    number = (await invoiceOf(ref)).number;
    await as(ops)
      .post(url(number), { fareAmount: 200, reason: 'x' })
      .expect(403);
    const res = await as(finance)
      .post(url(number), { fareAmount: 200, reason: 'Charged 20 km extra' })
      .expect(201);
    expect(res.body).toMatchObject({
      number: expect.stringMatching(/^GCN\/\d{4}\/000001$/),
      invoiceNumber: number,
      bookingReference: ref,
      taxableValue: 200,
      cgst: 5,
      sgst: 5,
      igst: 0,
      total: 210,
      settlement: 'refund',
      refunds: [{ amount: 210, status: 'processed', id: expect.any(String) }],
    });
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'invoices.credit_note'));
    expect(audit).toMatchObject({
      module: 'invoices',
      reason: 'Charged 20 km extra',
    });
    // The customer sees it on their invoice.
    const invoice = await as(customer)
      .get(`/api/v1/bookings/${ref}/invoice`)
      .expect(200);
    expect(invoice.body).toMatchObject({
      total: 1764,
      netTotal: 1554,
      creditNotes: [
        { number: res.body.number, total: 210, reason: 'Charged 20 km extra' },
      ],
    });
  });

  it('never credits more than the invoice, and the last credit takes the GST left', async () => {
    const over = await as(finance)
      .post(url(number), { fareAmount: 1500, reason: 'x' })
      .expect(400);
    expect(over.body).toMatchObject({
      code: 'CREDIT_ABOVE_INVOICE',
      message: 'At most ₹1480 of the fare can still be credited',
    });
    const tolls = await as(finance)
      .post(url(number), { tollsAmount: 1, reason: 'x' })
      .expect(400);
    expect(tolls.body.code).toBe('CREDIT_ABOVE_INVOICE');
    const none = await as(finance)
      .post(url(number), { reason: 'x' })
      .expect(400);
    expect(none.body.code).toBe('CREDIT_AMOUNT_REQUIRED');
    const rest = await as(finance)
      .post(url(number), {
        fareAmount: 1480,
        reason: 'Trip not done as booked',
      })
      .expect(201);
    // ₹84 GST was charged; ₹10 already credited.
    expect(rest.body).toMatchObject({
      taxableValue: 1480,
      cgst: 37,
      sgst: 37,
      total: 1554,
    });
    const nothing = await as(finance)
      .post(url(number), { fareAmount: 1, reason: 'x' })
      .expect(400);
    expect(nothing.body.message).toBe(
      'At most ₹0 of the fare can still be credited',
    );
    const [{ s }] = await db
      .select({ s: sql<number>`sum(${refunds.amountPaise})::int` })
      .from(refunds)
      .innerJoin(bookings, eq(bookings.id, refunds.bookingId))
      .where(eq(bookings.reference, ref));
    expect(s).toBe(176_400);
  });

  it('can take the vendor’s share off an unsettled payout', async () => {
    const other = await completedTrip();
    const n = (await invoiceOf(other)).number;
    const res = await as(finance)
      .post(url(n), {
        fareAmount: 100,
        reason: 'Late pickup',
        recoverFromVendor: true,
      })
      .expect(201);
    // 15% commission: payout on ₹1680 was ₹1428; on ₹1580 it is ₹1343.
    expect(res.body).toMatchObject({ total: 105, vendorRecovery: 85 });
    const [earning] = await db
      .select()
      .from(vendorEarnings)
      .innerJoin(bookings, eq(bookings.id, vendorEarnings.bookingId))
      .where(eq(bookings.reference, other));
    expect(earning.vendor_earnings).toMatchObject({
      farePaise: 158_000,
      payoutPaise: 134_300,
    });
    await db
      .update(vendorEarnings)
      .set({ status: 'settled' })
      .where(eq(vendorEarnings.id, earning.vendor_earnings.id));
    const settled = await as(finance)
      .post(url(n), { fareAmount: 100, reason: 'x', recoverFromVendor: true })
      .expect(409);
    expect(settled.body.code).toBe('VENDOR_ALREADY_SETTLED');
    // Without recovery GoCabxi bears it; refund: false when paid back another way.
    const offline = await as(finance)
      .post(url(n), {
        fareAmount: 100,
        reason: 'Paid back in cash',
        refund: false,
      })
      .expect(201);
    expect(offline.body).toMatchObject({
      settlement: 'none',
      refunds: [],
      vendorRecovery: 0,
    });
  });

  it('keeps a register for GST returns, with a CSV', async () => {
    const today = istDate(new Date());
    const list = await as(finance)
      .get(`/api/v1/admin/credit-notes?from=${today}&to=${today}`)
      .expect(200);
    expect(list.body).toHaveLength(4);
    const one = await as(finance)
      .get(
        `/api/v1/admin/credit-notes/${encodeURIComponent(list.body[0].number)}`,
      )
      .expect(200);
    expect(one.body.number).toBe(list.body[0].number);
    const file = await as(finance)
      .get(`/api/v1/admin/credit-notes.csv?from=${today}&to=${today}`)
      .expect(200);
    expect(file.headers['content-type']).toMatch(/text\/csv/);
    expect(file.text.split('\n')[0]).toContain('number,issuedAt,invoiceNumber');
    await as(ops).get('/api/v1/admin/credit-notes.csv').expect(403);
  });

  it('prints the credit note for staff and for the customer', async () => {
    const [note] = (
      await as(finance).get('/api/v1/admin/credit-notes').expect(200)
    ).body.filter((n: any) => n.bookingReference === ref);
    const enc = encodeURIComponent(note.number);
    const staffPage = await as(finance)
      .get(`/api/v1/admin/credit-notes/${enc}/html`)
      .expect(200);
    expect(staffPage.headers['content-type']).toMatch(/text\/html/);
    expect(staffPage.text).toContain('Credit Note');
    expect(staffPage.text).toContain(number);
    const mine = await as(customer)
      .get(`/api/v1/bookings/${ref}/credit-notes/${enc}/html`)
      .expect(200);
    expect(mine.text).toContain('Refunded to the original payment.');
    const invoicePage = await as(customer)
      .get(`/api/v1/bookings/${ref}/invoice.html`)
      .expect(200);
    expect(invoicePage.text).toContain('Credit notes against this invoice');
    const otherCustomer = await otpSignIn('+919000001155', 'Someone');
    await as(otherCustomer)
      .get(`/api/v1/bookings/${ref}/credit-notes/${enc}/html`)
      .expect(404);
  });
});
