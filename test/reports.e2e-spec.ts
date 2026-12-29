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
  vehicles,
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

describe('Reports and dashboard (e2e)', () => {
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

  let completed: string;
  let unpaid: string;
  let cancelled: string;
  const today = istDate(new Date());

  it('counts a completed, an unpaid and a cancelled booking on the dashboard', async () => {
    completed = await completedTrip(); // ₹1680 + 5% GST = ₹1764, invoiced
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
    unpaid = (
      await as(other)
        .post('/api/v1/bookings', {
          quoteId: quote.body.id,
          vehicleCategoryId: sedan,
        })
        .expect(201)
    ).body.reference;
    const quote2 = await http()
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
        pickupAt: new Date(
          Date.now() + (hours + 200) * 3_600_000,
        ).toISOString(),
      })
      .expect(201);
    cancelled = (
      await as(customer)
        .post('/api/v1/bookings', {
          quoteId: quote2.body.id,
          vehicleCategoryId: sedan,
        })
        .expect(201)
    ).body.reference;
    await pay(cancelled);
    await as(customer)
      .post(`/api/v1/bookings/${cancelled}/cancel`, {})
      .expect(200);
    expect(await statusOf(completed)).toBe('invoice_generated');

    const res = await as(superAdmin).get('/api/v1/admin/dashboard').expect(200);
    expect(res.body.period.to).toBe(today);
    expect(res.body.bookings).toEqual({
      total: 3,
      pendingPayment: 1,
      confirmed: 2,
      cancelled: 1,
    });
    expect(res.body.trips).toMatchObject({ active: 0, completed: 1 });
    expect(res.body.revenue).toMatchObject({
      invoices: 1,
      invoiced: 1764,
      taxableValue: 1680,
      gst: 84,
      commission: 252,
      vendorPayout: 1428,
      discounts: 0,
    });
    expect(res.body.revenue.collected).toBeGreaterThanOrEqual(1764);
    expect(res.body.revenue.netCollected).toBe(
      Math.round(
        (res.body.revenue.collected - res.body.revenue.refunded) * 100,
      ) / 100,
    );
    expect(res.body.vendors).toEqual({ active: 1, pendingApproval: 0 });
    expect(res.body.drivers).toMatchObject({
      active: 1,
      available: 1,
      onTrip: 0,
      lowWallet: null,
    });
    expect(res.body.vehicles).toMatchObject({ active: 1 });
    expect(res.body.documents).toEqual({ expired: 0, expiringWithin30Days: 0 });
    expect(res.body.support).toEqual({ open: 0, breached: 0 });
  });

  it('limits the period to the dates asked, in Indian time', async () => {
    const res = await as(superAdmin)
      .get('/api/v1/admin/dashboard?from=2020-01-01&to=2020-01-31')
      .expect(200);
    expect(res.body.bookings.total).toBe(0);
    expect(res.body.revenue.invoiced).toBe(0);
    // Current counts don't depend on the period.
    expect(res.body.bookings.pendingPayment).toBe(1);
    const bad = await as(superAdmin)
      .get('/api/v1/admin/dashboard?from=1-1-2026')
      .expect(400);
    expect(bad.body.code).toBe('INVALID_DATE');
    const reversed = await as(superAdmin)
      .get('/api/v1/admin/dashboard?from=2026-02-01&to=2026-01-01')
      .expect(400);
    expect(reversed.body.code).toBe('INVALID_PERIOD');
  });

  it('reports bookings by status and route, with the cancellation rate', async () => {
    const byStatus = await as(ops)
      .get('/api/v1/admin/reports/bookings?groupBy=status')
      .expect(200);
    expect(byStatus.body.summary).toMatchObject({
      bookings: 3,
      cancelled: 1,
      cancellationRate: 33.3,
    });
    expect(byStatus.body.summary.byStatus).toEqual({
      cancelled: 1,
      invoice_generated: 1,
      pending_payment: 1,
    });
    const byRoute = await as(ops)
      .get('/api/v1/admin/reports/bookings?groupBy=route')
      .expect(200);
    expect(byRoute.body.rows).toEqual([
      {
        route: 'Chennai → Vellore',
        bookings: 3,
        completed: 1,
        cancelled: 1,
        pendingPayment: 1,
        cancellationRate: 33.3,
      },
    ]);
    const bad = await as(ops)
      .get('/api/v1/admin/reports/bookings?groupBy=driver')
      .expect(400);
    expect(bad.body.code).toBe('UNKNOWN_GROUP_BY');
  });

  it('reports revenue by service', async () => {
    const res = await as(finance)
      .get('/api/v1/admin/reports/revenue?groupBy=service')
      .expect(200);
    expect(res.body.rows).toEqual([
      expect.objectContaining({
        service: expect.any(String),
        invoices: 1,
        grossFare: 1680,
        discounts: 0,
        taxableValue: 1680,
        gst: 84,
        invoiced: 1764,
        commission: 252,
        vendorPayout: 1428,
        averageFare: 1764,
      }),
    ]);
  });

  it('reports vendors, drivers, customers and routes', async () => {
    const vendorsRes = await as(ops)
      .get('/api/v1/admin/reports/vendors')
      .expect(200);
    expect(vendorsRes.body.rows[0]).toMatchObject({
      vendorCode: 'VND-BILL01',
      // The cancelled booking's offer was withdrawn: not counted in rates.
      offers: 2,
      accepted: 1,
      acceptanceRate: 100,
      respondedInTime: 100,
      assigned: 1,
      completed: 1,
      completionRate: 100,
      payout: 1428,
      commission: 252,
    });
    const driversRes = await as(ops)
      .get('/api/v1/admin/reports/drivers')
      .expect(200);
    expect(driversRes.body.rows).toEqual([
      expect.objectContaining({
        driver: 'Driver',
        vendor: 'Sri Travels',
        assigned: 1,
        completed: 1,
        km: 140,
        incidents: 0,
      }),
    ]);
    const customersRes = await as(ops)
      .get('/api/v1/admin/reports/customers')
      .expect(200);
    expect(customersRes.body.summary).toMatchObject({
      totalCustomers: 2,
      newCustomers: 2,
      customersWhoBooked: 2,
      repeatCustomers: 1,
      repeatRate: 50,
      bookingsPerCustomer: 1.5,
      cancellationRate: 33.3,
    });
    expect(customersRes.body.rows[0]).toMatchObject({
      customer: 'Ravi Kumar',
      bookings: 2,
      invoiced: 1764,
    });
    const routesRes = await as(ops)
      .get('/api/v1/admin/reports/routes')
      .expect(200);
    expect(routesRes.body.rows).toEqual([
      expect.objectContaining({
        route: 'Chennai → Vellore',
        bookings: 3,
        revenue: 1764,
        averageFare: 1764,
        averageKm: 140,
      }),
    ]);
  });

  it('reports payments, settlements and operations', async () => {
    const paymentsRes = await as(finance)
      .get('/api/v1/admin/reports/payments')
      .expect(200);
    expect(
      paymentsRes.body.summary.paid.count +
        paymentsRes.body.summary.refunded.count,
    ).toBe(2);
    expect(paymentsRes.body.summary.pending).toEqual({ count: 0, amount: 0 });
    const settlementsRes = await as(finance)
      .get('/api/v1/admin/reports/settlements')
      .expect(200);
    expect(settlementsRes.body.summary.earnings.pending).toEqual({
      count: 1,
      amount: 1428,
    });
    expect(settlementsRes.body.rows).toEqual([
      expect.objectContaining({
        vendor: 'Sri Travels',
        payable: 1428,
        settled: 0,
        commission: 252,
      }),
    ]);
    const opsRes = await as(ops)
      .get('/api/v1/admin/reports/operations')
      .expect(200);
    expect(opsRes.body.summary).toMatchObject({
      paidBookings: 2,
      allocated: 1,
      reassignmentRate: 0,
      offers: 2,
      vendorAcceptanceRate: 100,
      vendorSla: 100,
    });
    expect(opsRes.body.summary.averageAllocationMinutes).toEqual(
      expect.any(Number),
    );
    const unknown = await as(ops)
      .get('/api/v1/admin/reports/everything')
      .expect(400);
    expect(unknown.body.code).toBe('UNKNOWN_REPORT');
  });

  it('exports CSV only with reports.export, and audits it', async () => {
    const denied = await as(ops)
      .get('/api/v1/admin/reports/vendors?format=csv')
      .expect(403);
    expect(denied.body.code).toBe('EXPORT_NOT_ALLOWED');
    const res = await as(finance)
      .get('/api/v1/admin/reports/revenue?groupBy=day&format=csv')
      .expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="gocabxi-revenue-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const lines = res.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe(
      'day,invoices,grossFare,discounts,taxableValue,gst,reimbursements,invoiced,vendorPayout,commission,averageFare',
    );
    expect(lines[1]).toBe(`${today},1,1680,0,1680,84,0,1764,1428,252,1764`);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'reports.export'));
    expect(audit).toMatchObject({ module: 'reports', entityId: 'revenue' });
  });

  it('keeps reports and the dashboard from customers and vendors', async () => {
    await as(customer).get('/api/v1/admin/dashboard').expect(403);
    await as(customer).get('/api/v1/admin/reports/bookings').expect(403);
    const vendorDenied = await as(vendorToken)
      .get('/api/v1/admin/reports/revenue')
      .expect(403);
    expect(vendorDenied.body.code).toBe('PLATFORM_STAFF_ONLY');
    await as(vendorToken).get('/api/v1/admin/dashboard').expect(403);
    await as(customer).get('/api/v1/vendor/dashboard').expect(403);
  });

  it('shows the vendor its own dashboard and reports', async () => {
    const res = await as(vendorToken)
      .get('/api/v1/vendor/dashboard')
      .expect(200);
    expect(res.body.bookings).toMatchObject({
      newOffers: 0,
      accepted: 1,
      rejected: 0,
      upcomingTrips: 0,
      activeTrips: 0,
      completedTrips: 1,
    });
    expect(res.body.fleet).toMatchObject({
      drivers: 1,
      availableDrivers: 1,
      vehicles: 1,
      availableVehicles: 1,
      maintenanceVehicles: 0,
      documents: { expired: 0, expiringWithin30Days: 0 },
    });
    expect(res.body.earnings).toEqual({
      total: 1428,
      pendingSettlement: 1428,
      onHoldTrips: 0,
      settled: 0,
      thisPeriod: 1428,
    });
    expect(res.body.performance).toMatchObject({
      offers: 2,
      acceptanceRate: 100,
      assignmentSuccessRate: 100,
    });
    const drivers = await as(vendorToken)
      .get('/api/v1/vendor/reports/drivers')
      .expect(200);
    expect(drivers.body.rows).toHaveLength(1);
    const perf = await as(vendorToken)
      .get('/api/v1/vendor/reports/performance')
      .expect(200);
    expect(perf.body.rows).toEqual([
      expect.objectContaining({ vendorCode: 'VND-BILL01', completed: 1 }),
    ]);
  });

  it('flags documents that expire within 30 days', async () => {
    await db
      .update(vehicles)
      .set({ insuranceExpiry: istDate(new Date(Date.now() + 10 * 86_400_000)) })
      .where(eq(vehicles.vendorId, vendorId));
    const res = await as(superAdmin).get('/api/v1/admin/dashboard').expect(200);
    expect(res.body.documents).toEqual({ expired: 0, expiringWithin30Days: 1 });
  });
});
