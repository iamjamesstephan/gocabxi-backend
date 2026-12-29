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
  couponRedemptions,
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

describe('Coupons (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let chennai: string;
  let sedan: string;
  let customer: string;
  let other: string;
  let superAdmin: string;
  let marketing: string;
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
    delete: (url: string) =>
      http().delete(url).set('Authorization', `Bearer ${token}`),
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
    couponCodes?: string[],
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
        couponCodes,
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
      nightChargePaise: 30_000,
    });
    superAdmin = await staff('+919000001101', 'super_admin');
    marketing = await staff('+919000001106', 'marketing');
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

  const at = (days: number, hhmm: string) =>
    `${istDate(new Date(Date.now() + days * 86_400_000))}T${hhmm}:00+05:30`;
  const quoteFor = async (pickupAt = at(20, '10:00')) =>
    (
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
          pickupAt,
        })
        .expect(201)
    ).body.id as string;
  const check = (token: string, codes: string[], quoteId: string) =>
    as(token).post('/api/v1/coupons/check', {
      quoteId,
      vehicleCategoryId: sedan,
      codes,
    });
  const book = async (token: string, codes: string[], pickupAt?: string) => {
    const res = await as(token)
      .post('/api/v1/bookings', {
        quoteId: await quoteFor(pickupAt),
        vehicleCategoryId: sedan,
        couponCodes: codes,
      })
      .expect(201);
    return res.body;
  };
  const create = (body: object) =>
    as(marketing).post('/api/v1/admin/coupons', body);
  const ids: Record<string, string> = {};

  it('lets Marketing create coupons; customers can’t', async () => {
    await as(customer)
      .post('/api/v1/admin/coupons', {
        name: 'x',
        discountType: 'fixed',
        amount: 10,
      })
      .expect(403);
    const res = await create({
      code: 'go100',
      name: '₹100 off your first ride',
      discountType: 'fixed',
      amount: 100,
      customerEligibility: 'new',
      visible: true,
    }).expect(201);
    expect(res.body).toMatchObject({
      code: 'GO100',
      summary: '₹100 off',
      perCustomerLimit: 1,
      status: 'active',
      usage: { uses: 0, remaining: null },
    });
    ids.GO100 = res.body.id;
    ids.TEN = (
      await create({
        code: 'TEN',
        name: '10% off up to ₹150',
        discountType: 'percent',
        percent: 10,
        maxDiscount: 150,
        minFare: 1000,
        stackable: true,
      }).expect(201)
    ).body.id;
    await create({
      code: 'FLAT50',
      name: '₹50 off',
      discountType: 'fixed',
      amount: 50,
      stackable: true,
    }).expect(201);
    const generated = await create({
      name: 'Generated',
      discountType: 'percent',
      percent: 5,
    }).expect(201);
    expect(generated.body.code).toMatch(/^GO[A-Z0-9]{6}$/);
    const dup = await create({
      code: 'GO100',
      name: 'Again',
      discountType: 'fixed',
      amount: 1,
    }).expect(409);
    expect(dup.body.code).toBe('COUPON_CODE_EXISTS');
    const bad = await create({
      name: 'No percent',
      discountType: 'percent',
    }).expect(400);
    expect(bad.body.code).toBe('COUPON_PERCENT_REQUIRED');
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, ids.GO100));
    expect(audit).toMatchObject({
      action: 'coupons.create',
      module: 'coupons',
    });
  });

  it('lists visible offers publicly', async () => {
    const res = await http().get('/api/v1/coupons/offers').expect(200);
    expect(res.body).toEqual([
      expect.objectContaining({
        code: 'GO100',
        discount: '₹100 off',
        forNewCustomers: true,
      }),
    ]);
  });

  it('shows the discount before booking, and books with it', async () => {
    const quoteId = await quoteFor();
    const res = await check(customer, ['go100'], quoteId).expect(200);
    expect(res.body).toMatchObject({
      coupons: [{ code: 'GO100', discount: 100 }],
      discount: 100,
      originalTotal: 1764,
      fare: { discount: 100, total: 1659 }, // (1680 − 100) + 5% GST
    });
    const booking = await book(customer, ['GO100']);
    expect(booking).toMatchObject({
      coupons: [
        { code: 'GO100', name: '₹100 off your first ride', discount: 100 },
      ],
      fare: { discount: 100, total: 1659 },
    });
    const again = await check(customer, ['GO100'], quoteId).expect(400);
    expect(again.body).toMatchObject({
      code: 'COUPON_ALREADY_USED',
      message: 'You have already used GO100',
    });
    const order = await pay(booking.reference);
    expect(order.amount).toBe(1659);
    // Now a returning customer.
    const returning = await check(customer, ['GO100'], quoteId).expect(400);
    expect(returning.body.code).toBe('COUPON_NEW_CUSTOMERS_ONLY');
  });

  it('stacks only stackable coupons, each on what is left', async () => {
    const quoteId = await quoteFor();
    const res = await check(other, ['TEN', 'FLAT50'], quoteId).expect(200);
    // 10% of ₹1680 = ₹168, capped at ₹150; then ₹50.
    expect(res.body).toMatchObject({
      coupons: [
        { code: 'TEN', discount: 150 },
        { code: 'FLAT50', discount: 50 },
      ],
      discount: 200,
      fare: { total: 1554 },
    });
    const notStackable = await check(other, ['GO100', 'TEN'], quoteId).expect(
      400,
    );
    expect(notStackable.body.code).toBe('COUPONS_NOT_STACKABLE');
    const twice = await check(other, ['TEN', 'ten'], quoteId).expect(400);
    expect(twice.body.code).toBe('COUPON_REPEATED');
  });

  it('checks dates, status, eligibility and the minimum fare', async () => {
    const quoteId = await quoteFor();
    const [{ id: otherCategory }] = await db
      .insert(vehicleCategories)
      .values({ name: 'SUV', seatingCapacity: 7 })
      .returning({ id: vehicleCategories.id });
    await create({
      code: 'SUVONLY',
      name: 'SUV',
      discountType: 'fixed',
      amount: 100,
      vehicleCategoryIds: [otherCategory],
    }).expect(201);
    await create({
      code: 'OLD',
      name: 'Old',
      discountType: 'fixed',
      amount: 100,
      startsAt: '2026-01-01T00:00:00+05:30',
      endsAt: '2026-02-01T00:00:00+05:30',
    }).expect(201);
    await create({
      code: 'SOON',
      name: 'Soon',
      discountType: 'fixed',
      amount: 100,
      startsAt: '2030-01-01T00:00:00+05:30',
    }).expect(201);
    await create({
      code: 'BIG',
      name: 'Big trips',
      discountType: 'fixed',
      amount: 100,
      minFare: 5000,
    }).expect(201);
    const paused = await create({
      code: 'PAUSED',
      name: 'Paused',
      discountType: 'fixed',
      amount: 100,
    }).expect(201);
    await as(marketing)
      .post(`/api/v1/admin/coupons/${paused.body.id}/pause`)
      .expect(200);
    const routeOnly = await create({
      code: 'ROUTE',
      name: 'Route',
      discountType: 'fixed',
      amount: 100,
      routes: [{ pickupCityId: chennai, dropCityId: chennai }],
    }).expect(201);
    expect(routeOnly.body.routes).toHaveLength(1);

    const expect400 = async (code: string, errorCode: string) => {
      const res = await check(other, [code], quoteId).expect(400);
      expect(res.body.code).toBe(errorCode);
      return res.body.message as string;
    };
    await expect400('SUVONLY', 'COUPON_NOT_APPLICABLE');
    await expect400('ROUTE', 'COUPON_NOT_APPLICABLE'); // the drop has no city
    await expect400('OLD', 'COUPON_EXPIRED');
    await expect400('SOON', 'COUPON_NOT_STARTED');
    expect(await expect400('BIG', 'COUPON_MIN_FARE')).toBe(
      'BIG needs a fare of at least ₹5000',
    );
    await expect400('PAUSED', 'COUPON_PAUSED');
    await expect400('NOPE', 'COUPON_INVALID');
    const travelled = await create({
      code: 'LOYAL',
      name: 'Loyal',
      discountType: 'fixed',
      amount: 100,
      customerEligibility: 'existing',
    }).expect(201);
    expect(travelled.body.customerEligibility).toBe('existing');
    await expect400('LOYAL', 'COUPON_EXISTING_CUSTOMERS_ONLY');
  });

  it('holds the total usage limit; a cancelled booking gives its use back', async () => {
    const limited = await create({
      code: 'ONLYONE',
      name: 'Only one',
      discountType: 'fixed',
      amount: 75,
      usageLimit: 1,
      perCustomerLimit: null,
    }).expect(201);
    const first = await book(customer, ['ONLYONE']);
    const quoteId = await quoteFor();
    const full = await check(other, ['ONLYONE'], quoteId).expect(400);
    expect(full.body.code).toBe('COUPON_USED_UP');
    const bookedAnyway = await as(other)
      .post('/api/v1/bookings', {
        quoteId,
        vehicleCategoryId: sedan,
        couponCodes: ['ONLYONE'],
      })
      .expect(400);
    expect(bookedAnyway.body.code).toBe('COUPON_USED_UP');

    await as(customer)
      .post(`/api/v1/bookings/${first.reference}/cancel`, {})
      .expect(200);
    await check(other, ['ONLYONE'], quoteId).expect(200);
    const detail = await as(marketing)
      .get(`/api/v1/admin/coupons/${limited.body.id}`)
      .expect(200);
    expect(detail.body.usage).toMatchObject({
      uses: 0,
      released: 1,
      remaining: 1,
    });
    const uses = await as(marketing)
      .get(`/api/v1/admin/coupons/${limited.body.id}/redemptions`)
      .expect(200);
    expect(uses.body).toEqual([
      expect.objectContaining({
        reference: first.reference,
        customer: 'Ravi Kumar',
        discount: 75,
        status: 'released',
      }),
    ]);
  });

  it('pays the vendor on the fare before the discount', async () => {
    await create({
      code: 'THANKS',
      name: 'Thanks',
      discountType: 'fixed',
      amount: 100,
      perCustomerLimit: null,
    }).expect(201);
    const reference = await completedTrip({}, ['THANKS']);
    const [row] = await db
      .select({ invoice: invoices, earning: vendorEarnings })
      .from(invoices)
      .innerJoin(vendorEarnings, eq(vendorEarnings.invoiceId, invoices.id))
      .innerJoin(bookings, eq(bookings.id, invoices.bookingId))
      .where(eq(bookings.reference, reference));
    const fare = row.invoice.taxablePaise + 10_000; // before the ₹100 discount
    expect(row.invoice.lines).toContainEqual({
      description: 'Discount',
      amountPaise: -10_000,
      taxable: true,
    });
    // 15% commission on the fare before the discount: GoCabxi funds coupons.
    expect(row.earning).toMatchObject({
      farePaise: fare,
      commissionPaise: Math.round(fare * 0.15),
      payoutPaise: fare - Math.round(fare * 0.15),
    });
    const revenue = await as(superAdmin)
      .get('/api/v1/admin/reports/revenue?groupBy=service')
      .expect(200);
    expect(revenue.body.rows[0]).toMatchObject({
      grossFare: fare / 100,
      discounts: 100,
      taxableValue: row.invoice.taxablePaise / 100,
    });
  });

  it('keeps the coupon when a booking is rescheduled, worked out on the new fare', async () => {
    await create({
      code: 'PCT10',
      name: '10% off',
      discountType: 'percent',
      percent: 10,
      perCustomerLimit: null,
    }).expect(201);
    const booking = await book(other, ['PCT10'], at(30, '10:00'));
    expect(booking.fare).toMatchObject({ discount: 168, total: 1587.6 });
    const res = await as(other)
      .post(`/api/v1/bookings/${booking.reference}/reschedule`, {
        pickupAt: at(30, '23:00'),
      })
      .expect(200);
    // ₹1980 with the night charge; 10% = ₹198; (1980 − 198) + 5%.
    expect(res.body).toMatchObject({ total: 1871.1 });
    expect(res.body.fare.discount).toBe(198);
    const [redemption] = await db
      .select()
      .from(couponRedemptions)
      .innerJoin(bookings, eq(bookings.id, couponRedemptions.bookingId))
      .where(eq(bookings.reference, booking.reference));
    expect(redemption.coupon_redemptions.discountPaise).toBe(19_800);
  });

  it('locks the code once used, and archives instead of deleting', async () => {
    const used = await as(marketing)
      .patch(`/api/v1/admin/coupons/${ids.GO100}`, { code: 'GO200' })
      .expect(409);
    expect(used.body.code).toBe('COUPON_CODE_LOCKED');
    const renamed = await as(marketing)
      .patch(`/api/v1/admin/coupons/${ids.GO100}`, { name: 'Welcome ₹100' })
      .expect(200);
    expect(renamed.body).toMatchObject({
      name: 'Welcome ₹100',
      usage: { uses: 1, discountGiven: 100 },
    });
    const archived = await as(marketing)
      .delete(`/api/v1/admin/coupons/${ids.TEN}`)
      .expect(200);
    expect(archived.body.status).toBe('archived');
    const gone = await check(other, ['TEN'], await quoteFor()).expect(400);
    expect(gone.body.code).toBe('COUPON_INVALID');
    const list = await as(marketing)
      .get('/api/v1/admin/coupons?status=archived')
      .expect(200);
    expect(list.body.map((c: any) => c.code)).toEqual(['TEN']);
  });
});
