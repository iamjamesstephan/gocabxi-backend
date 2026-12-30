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
  creditNotes,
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

describe('Corporate bookings (e2e)', () => {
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
  let oneWayId: string;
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
    oneWayId = oneWay;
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

  const quoteId = async () => {
    hours += 48;
    return (
      await http()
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
        .expect(201)
    ).body.id as string;
  };
  let account: string;
  let approver: string;
  let employeeMember: string;
  let first: string;
  const base = () => `/api/v1/admin/corporate/accounts/${account}`;
  const book = async (token: string, extra: object = {}, status = 201) => {
    const id = await quoteId();
    return as(token)
      .post(`/api/v1/corporate/accounts/${account}/bookings`, {
        quoteId: id,
        vehicleCategoryId: sedan,
        ...extra,
      })
      .expect(status);
  };
  const credit = async () =>
    (await as(finance).get(base()).expect(200)).body.credit;

  it('lets Operations set up a company, and Finance its credit terms', async () => {
    const created = await as(ops)
      .post('/api/v1/admin/corporate/accounts', {
        name: 'Acme',
        legalName: 'Acme Technologies Private Limited',
        gstin: '33aabca1234f1z5',
        billingAddress: '12 Anna Salai, Chennai',
        billingState: 'Tamil Nadu',
        billingEmail: 'Accounts@Acme.example',
        contactName: 'Priya Raman',
        contactMobile: '+919876500001',
        costCenters: ['Sales', 'Engineering'],
        costCenterRequired: true,
      })
      .expect(201);
    account = created.body.id;
    expect(created.body).toMatchObject({
      code: expect.stringMatching(/^CRP-[A-Z0-9]{6}$/),
      gstin: '33AABCA1234F1Z5',
      billingEmail: 'accounts@acme.example',
      terms: { paymentTerms: 'prepaid', discountPercent: 0 },
      credit: null,
    });
    const bad = await as(ops)
      .post('/api/v1/admin/corporate/accounts', {
        ...created.body,
        gstin: 'NOPE',
        name: 'X',
      })
      .expect(400);
    expect(bad.body.code).toBe('INVALID_GSTIN');
    // Operations can't set credit terms; Finance can.
    await as(ops)
      .put(`${base()}/terms`, {
        paymentTerms: 'postpaid',
        creditLimit: 1,
        reason: 'x',
      })
      .expect(403);
    const noLimit = await as(finance)
      .put(`${base()}/terms`, { paymentTerms: 'postpaid', reason: 'Contract' })
      .expect(400);
    expect(noLimit.body.code).toBe('CREDIT_LIMIT_REQUIRED');
    const terms = await as(finance)
      .put(`${base()}/terms`, {
        paymentTerms: 'postpaid',
        creditLimit: 4000,
        creditDays: 30,
        discountPercent: 10,
        approvalRequired: true,
        reason: 'Contract signed 2 Jan',
      })
      .expect(200);
    expect(terms.body).toMatchObject({
      terms: {
        paymentTerms: 'postpaid',
        creditLimit: 4000,
        discountPercent: 10,
        approvalRequired: true,
      },
      credit: { outstanding: 0, available: 4000 },
    });
    const vendorTry = await as(vendorToken)
      .get('/api/v1/admin/corporate/accounts')
      .expect(403);
    expect(vendorTry.body.code).toBe('FORBIDDEN');
  });

  it('adds authorised users by mobile, creating accounts for new numbers', async () => {
    const employee = await as(ops)
      .post(`${base()}/members`, {
        mobile: '+919000001110',
        employeeCode: 'EMP-1',
        defaultCostCenter: 'Sales',
      })
      .expect(201);
    employeeMember = employee.body.id;
    expect(employee.body).toMatchObject({
      name: 'Ravi Kumar',
      role: 'employee',
      defaultCostCenter: 'Sales',
    });
    const admin = await as(ops)
      .post(`${base()}/members`, {
        mobile: '+919000001140',
        name: 'Priya Raman',
        role: 'admin',
      })
      .expect(201);
    expect(admin.body).toMatchObject({ name: 'Priya Raman', role: 'admin' });
    approver = await otpSignIn('+919000001140');
    const again = await as(ops)
      .post(`${base()}/members`, { mobile: '+919000001110' })
      .expect(409);
    expect(again.body.code).toBe('MEMBER_EXISTS');
    const vendorMobile = await as(ops)
      .post(`${base()}/members`, { mobile: '+919000001120' })
      .expect(409);
    expect(vendorMobile.body.code).toBe('MOBILE_NOT_CUSTOMER');
    const noName = await as(ops)
      .post(`${base()}/members`, { mobile: '+919000001199' })
      .expect(400);
    expect(noName.body.code).toBe('NAME_REQUIRED');
    const wrongCc = await as(ops)
      .post(`${base()}/members`, {
        mobile: '+919000001198',
        name: 'X',
        defaultCostCenter: 'HR',
      })
      .expect(400);
    expect(wrongCc.body.code).toBe('UNKNOWN_COST_CENTER');
  });

  it('shows employees their accounts and the contract fare', async () => {
    const mine = await as(customer)
      .get('/api/v1/corporate/accounts')
      .expect(200);
    expect(mine.body).toEqual([
      expect.objectContaining({
        id: account,
        name: 'Acme',
        role: 'employee',
        approvalRequired: true,
        defaultCostCenter: 'Sales',
      }),
    ]);
    const priced = await as(customer)
      .get(`/api/v1/corporate/accounts/${account}/quotes/${await quoteId()}`)
      .expect(200);
    // ₹1680 less 10% = ₹1512, + 5% GST.
    expect(priced.body.options).toEqual([
      expect.objectContaining({
        publicTotal: 1764,
        fare: expect.objectContaining({ discount: 168, total: 1587.6 }),
      }),
    ]);
    const outsider = await as(other)
      .get(`/api/v1/corporate/accounts/${account}/quotes/${await quoteId()}`)
      .expect(404);
    expect(outsider.body.code).toBe('COMPANY_NOT_FOUND');
  });

  it('books postpaid with approval, and never asks the employee to pay', async () => {
    const res = await book(customer);
    first = res.body.reference;
    expect(res.body).toMatchObject({
      status: 'pending_approval',
      fare: { total: 1587.6 },
      corporate: { accountId: account, costCenter: 'Sales', postpaid: true },
    });
    const pay = await as(customer)
      .post(`/api/v1/bookings/${first}/payments`)
      .expect(409);
    expect(pay.body.code).toBe('BILLED_TO_COMPANY');
    const coupons = await book(customer, { couponCodes: ['GO100'] }, 400);
    expect(coupons.body.code).toBe('COUPONS_NOT_FOR_COMPANY');
    const cc = await book(customer, { costCenter: 'Marketing' }, 400);
    expect(cc.body.code).toBe('UNKNOWN_COST_CENTER');
    expect(await credit()).toEqual({ outstanding: 1587.6, available: 2412.4 });
  });

  it('lets the company approver approve; the booking then goes to vendors', async () => {
    expect(
      (await as(customer).get('/api/v1/corporate/approvals').expect(200)).body,
    ).toEqual([]);
    await as(customer)
      .post(`/api/v1/corporate/approvals/${first}/approve`)
      .expect(404);
    const queue = await as(approver)
      .get('/api/v1/corporate/approvals')
      .expect(200);
    expect(queue.body).toEqual([
      expect.objectContaining({
        reference: first,
        employee: 'Ravi Kumar',
        costCenter: 'Sales',
        total: 1587.6,
      }),
    ]);
    const res = await as(approver)
      .post(`/api/v1/corporate/approvals/${first}/approve`, {
        note: 'Client visit',
      })
      .expect(200);
    expect(res.body.status).toBe('vendor_offered');
    const again = await as(approver)
      .post(`/api/v1/corporate/approvals/${first}/approve`)
      .expect(409);
    expect(again.body.code).toBe('NOT_PENDING_APPROVAL');
    const offers = await as(vendorToken)
      .get('/api/v1/vendor/offers?status=offered')
      .expect(200);
    expect(offers.body.map((o: any) => o.booking.reference)).toContain(first);
  });

  it('holds the credit limit; a rejected booking frees its credit', async () => {
    const second = (await book(customer)).body.reference;
    expect(await credit()).toEqual({ outstanding: 3175.2, available: 824.8 });
    const over = await book(customer, {}, 400);
    expect(over.body).toMatchObject({
      code: 'CREDIT_LIMIT_EXCEEDED',
      message:
        "This booking is more than the company's available credit (₹824.8)",
    });
    const rejected = await as(approver)
      .post(`/api/v1/corporate/approvals/${second}/reject`, {
        reason: 'Use the train',
      })
      .expect(200);
    expect(rejected.body).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Not approved: Use the train',
    });
    expect(await credit()).toEqual({ outstanding: 1587.6, available: 2412.4 });
  });

  it('lets Operations book for an employee without approval', async () => {
    const res = await as(ops)
      .post(`${base()}/bookings`, {
        memberId: employeeMember,
        quoteId: await quoteId(),
        vehicleCategoryId: sedan,
        costCenter: 'Engineering',
        passengerName: 'Guest of Ravi',
      })
      .expect(201);
    expect(res.body).toMatchObject({
      status: 'vendor_offered',
      passenger: { name: 'Guest of Ravi' },
      corporate: { costCenter: 'Engineering', postpaid: true },
    });
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.reference, res.body.reference));
    expect(row.bookedByUserId).not.toBeNull();
    const list = await as(ops).get(`${base()}/bookings`).expect(200);
    expect(list.body).toHaveLength(3);
  });

  it('invoices the company with its GSTIN; the vendor is paid on the full fare', async () => {
    const offers = await as(vendorToken)
      .get('/api/v1/vendor/offers?status=offered')
      .expect(200);
    const offer = offers.body.find((o: any) => o.booking.reference === first);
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
      .post(`/api/v1/driver/trips/${first}/arrived`)
      .expect(200);
    const code = (
      await as(customer).get(`/api/v1/bookings/${first}`).expect(200)
    ).body.trip.startOtp;
    await as(pair.token)
      .post(`/api/v1/driver/trips/${first}/start`, {
        otp: code,
        odometerKm: 10_000,
      })
      .expect(200);
    await as(pair.token)
      .post(`/api/v1/driver/trips/${first}/complete`, { odometerKm: 10_140 })
      .expect(200);
    const [row] = await db
      .select({
        invoice: invoices,
        earning: vendorEarnings,
        status: bookings.status,
      })
      .from(invoices)
      .innerJoin(bookings, eq(bookings.id, invoices.bookingId))
      .innerJoin(vendorEarnings, eq(vendorEarnings.invoiceId, invoices.id))
      .where(eq(bookings.reference, first));
    expect(row.status).toBe('invoice_generated');
    expect(row.invoice).toMatchObject({ totalPaise: 158_760, paidPaise: 0 });
    expect(row.invoice.customer).toMatchObject({
      name: 'Acme Technologies Private Limited',
      gstin: '33AABCA1234F1Z5',
      employee: 'Ravi Kumar',
      costCenter: 'Sales',
    });
    expect(row.earning).toMatchObject({
      farePaise: 168_000,
      commissionPaise: 25_200,
    });
  });

  it('bills the month on a statement and records the payment', async () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    const day = istDate(yesterday);
    await db
      .update(invoices)
      .set({ issuedAt: yesterday })
      .where(
        eq(
          invoices.bookingId,
          (
            await db
              .select()
              .from(bookings)
              .where(eq(bookings.reference, first))
          )[0].id,
        ),
      );
    await as(ops)
      .post(`${base()}/statements`, { from: day, to: day })
      .expect(403);
    const today = await as(finance)
      .post(`${base()}/statements`, { from: day, to: istDate(new Date()) })
      .expect(400);
    expect(today.body.code).toBe('STATEMENT_PERIOD_NOT_OVER');
    const res = await as(finance)
      .post(`${base()}/statements`, { from: day, to: day })
      .expect(201);
    expect(res.body).toMatchObject({
      number: expect.stringMatching(/^CST\/\d{4}\/0001$/),
      total: 1587.6,
      balance: 1587.6,
      status: 'issued',
      overdue: false,
      account: { legalName: 'Acme Technologies Private Limited' },
      byCostCenter: [{ costCenter: 'Sales', trips: 1, amount: 1587.6 }],
      items: [
        expect.objectContaining({
          reference: first,
          kind: 'trip',
          employee: 'Ravi Kumar',
          costCenter: 'Sales',
        }),
      ],
    });
    const statement = res.body.id;
    const twice = await as(finance)
      .post(`${base()}/statements`, { from: day, to: day })
      .expect(400);
    expect(twice.body.code).toBe('NOTHING_TO_BILL');

    // The company admin sees it; an employee doesn't.
    const companyView = await as(approver)
      .get(`/api/v1/corporate/accounts/${account}/statements`)
      .expect(200);
    expect(companyView.body.map((s: any) => s.id)).toEqual([statement]);
    const denied = await as(customer)
      .get(`/api/v1/corporate/accounts/${account}/statements`)
      .expect(403);
    expect(denied.body.code).toBe('COMPANY_ADMIN_ONLY');
    const file = await as(approver)
      .get(`/api/v1/corporate/accounts/${account}/statements/${statement}/csv`)
      .expect(200);
    expect(file.headers['content-type']).toMatch(/text\/csv/);
    expect(file.text).toContain(first);

    const part = await as(finance)
      .post(`/api/v1/admin/corporate/statements/${statement}/payments`, {
        amount: 1000,
        paidOn: day,
        method: 'NEFT',
        reference: 'UTR123',
      })
      .expect(201);
    expect(part.body).toMatchObject({
      paid: 1000,
      balance: 587.6,
      status: 'issued',
    });
    const tooMuch = await as(finance)
      .post(`/api/v1/admin/corporate/statements/${statement}/payments`, {
        amount: 600,
        paidOn: day,
        method: 'NEFT',
      })
      .expect(400);
    expect(tooMuch.body.code).toBe('AMOUNT_ABOVE_DUE');
    // Still owed: the statement's balance and the unbilled Operations booking.
    expect(await credit()).toEqual({ outstanding: 2175.2, available: 1824.8 });
    const paid = await as(finance)
      .post(`/api/v1/admin/corporate/statements/${statement}/payments`, {
        amount: 587.6,
        paidOn: day,
        method: 'NEFT',
      })
      .expect(201);
    expect(paid.body).toMatchObject({
      balance: 0,
      status: 'paid',
      payments: [expect.anything(), expect.anything()],
    });
  });

  it('credits a postpaid company on its statement, not by refund', async () => {
    const [inv] = await db
      .select({ number: invoices.number })
      .from(invoices)
      .innerJoin(bookings, eq(bookings.id, invoices.bookingId))
      .where(eq(bookings.reference, first));
    const note = await as(finance)
      .post(
        `/api/v1/admin/invoices/${encodeURIComponent(inv.number)}/credit-notes`,
        {
          fareAmount: 100,
          reason: 'Waiting time disputed',
        },
      )
      .expect(201);
    expect(note.body).toMatchObject({
      settlement: 'statement',
      refunds: [],
      total: 105,
      customer: { gstin: '33AABCA1234F1Z5' },
    });
    // Off what the company owes: ₹1587.60 unbilled less the ₹105 credit.
    expect(await credit()).toEqual({ outstanding: 1482.6, available: 2517.4 });
    await db
      .update(creditNotes)
      .set({ issuedAt: new Date(Date.now() - 86_400_000) })
      .where(eq(creditNotes.reason, 'Waiting time disputed'));
    const day = istDate(new Date(Date.now() - 86_400_000));
    const onlyCredit = await as(finance)
      .post(`${base()}/statements`, { from: day, to: day })
      .expect(400);
    expect(onlyCredit.body.code).toBe('CREDITS_EXCEED_CHARGES');
  });

  it('uses a company rate card over the public rate', async () => {
    await db.insert(pricingRules).values({
      name: 'Acme sedan contract',
      serviceTypeId: oneWayId,
      vehicleCategoryId: sedan,
      method: 'per_km',
      perKmPaise: 1_000,
      corporateAccountId: account,
    });
    const priced = await as(customer)
      .get(`/api/v1/corporate/accounts/${account}/quotes/${await quoteId()}`)
      .expect(200);
    // ₹1400 contract, less 10% = ₹1260, + 5% GST.
    expect(priced.body.options[0]).toMatchObject({
      publicTotal: 1764,
      fare: { total: 1323 },
    });
    const publicQuote = await http()
      .get(`/api/v1/quotes/${await quoteId()}`)
      .expect(200);
    expect(publicQuote.body.options[0].fare.total).toBe(1764);
  });

  it('stops new bookings on a suspended account', async () => {
    await as(ops).post(`${base()}/suspend`, { reason: 'x' }).expect(403);
    await as(superAdmin)
      .post(`${base()}/suspend`, { reason: 'Overdue' })
      .expect(200);
    const res = await book(customer, {}, 409);
    expect(res.body.code).toBe('COMPANY_SUSPENDED');
    expect(
      (await as(customer).get('/api/v1/corporate/accounts').expect(200)).body,
    ).toEqual([]);
    await as(superAdmin)
      .post(`${base()}/activate`, { reason: 'Paid' })
      .expect(200);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.entityId, account),
          eq(auditLogs.action, 'corporate.configure'),
        ),
      );
    expect(audit).toMatchObject({
      module: 'corporate',
      reason: 'Contract signed 2 Jan',
    });
  });
});
