import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  auditLogs,
  bookingChanges,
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
  trips,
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

describe('Rescheduling and booking edits (e2e)', () => {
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
  let vendorToken: string;
  let pair: { driverId: string; vehicleId: string; token: string };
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
      // ₹300 from 22:00 to 06:00 (the platform's night window).
      nightChargePaise: 30_000,
    });
    superAdmin = await staff('+919000001101', 'super_admin');
    ops = await staff('+919000001102', 'operations_executive');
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

  /** A pickup at HH:MM IST, `days` from today. */
  const at = (days: number, hhmm: string) =>
    `${istDate(new Date(Date.now() + days * 86_400_000))}T${hhmm}:00+05:30`;
  const book = async (pickupAt: string, token = customer) => {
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
        pickupAt,
      })
      .expect(201);
    const res = await as(token)
      .post('/api/v1/bookings', {
        quoteId: quote.body.id,
        vehicleCategoryId: sedan,
      })
      .expect(201);
    return res.body.reference as string;
  };
  const offerFor = async (reference: string) => {
    const offers = await as(vendorToken)
      .get('/api/v1/vendor/offers')
      .expect(200);
    return offers.body.find((o: any) => o.booking.reference === reference);
  };
  const assigned = async (pickupAt: string) => {
    const reference = await book(pickupAt);
    await pay(reference);
    const offer = await offerFor(reference);
    await as(vendorToken)
      .post(`/api/v1/vendor/offers/${offer.offerId}/accept`)
      .expect(200);
    await as(vendorToken)
      .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, {
        driverId: pair.driverId,
        vehicleId: pair.vehicleId,
      })
      .expect(200);
    return reference;
  };
  const tripOf = async (reference: string) =>
    (
      await db
        .select({ status: trips.status })
        .from(trips)
        .innerJoin(bookings, eq(bookings.id, trips.bookingId))
        .where(eq(bookings.reference, reference))
    )[0]?.status;

  let paid: string;

  it('prices a night pickup higher; the difference can be paid before the trip', async () => {
    paid = await book(at(10, '10:00'));
    await pay(paid); // ₹1680 + 5% = ₹1764
    expect(await statusOf(paid)).toBe('vendor_offered');

    const preview = await as(customer)
      .get(
        `/api/v1/bookings/${paid}/reschedule?pickupAt=${encodeURIComponent(at(10, '23:00'))}`,
      )
      .expect(200);
    expect(preview.body).toMatchObject({
      current: { total: 1764 },
      proposed: { total: 2079 }, // + ₹300 night charge, + GST
      difference: 315,
      refund: 0,
      amountDue: 315,
      reschedulesLeft: 1,
    });
    expect(await statusOf(paid)).toBe('vendor_offered'); // nothing changed

    const res = await as(customer)
      .post(`/api/v1/bookings/${paid}/reschedule`, {
        pickupAt: at(10, '23:00'),
      })
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'vendor_offered',
      previousTotal: 1764,
      total: 2079,
      difference: 315,
      refund: null,
      amountDue: 315,
      driver: 'none',
      reschedulesLeft: 1,
    });
    expect(res.body.fare.lines.map((l: any) => l.code)).toContain(
      'night_charge',
    );
    // The vendor's open offer shows the new time.
    const offer = await offerFor(paid);
    expect(new Date(offer.booking.pickupAt).toISOString()).toBe(
      new Date(at(10, '23:00')).toISOString(),
    );

    const order = await pay(paid);
    expect(order).toMatchObject({ amount: 315, purpose: 'balance' });
    const again = await as(customer)
      .post(`/api/v1/bookings/${paid}/payments`)
      .expect(409);
    expect(again.body.code).toBe('NOTHING_DUE');
  });

  it('refunds the difference when the new time costs less', async () => {
    const res = await as(customer)
      .post(`/api/v1/bookings/${paid}/reschedule`, {
        pickupAt: at(11, '09:30'),
        reason: 'Earlier train',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      total: 1764,
      difference: -315,
      refund: { amount: 315, status: 'processed' },
      amountDue: 0,
      reschedulesLeft: 0,
    });
    const changes = await as(customer)
      .get(`/api/v1/bookings/${paid}/changes`)
      .expect(200);
    expect(changes.body.changes).toHaveLength(2);
    expect(changes.body.changes[0]).toMatchObject({
      kind: 'reschedule',
      fareBefore: 2079,
      fareAfter: 1764,
      reason: 'Earlier train',
      by: { type: 'you' },
    });
  });

  it('limits customers to the configured number of reschedules; Operations can still move it', async () => {
    const res = await as(customer)
      .post(`/api/v1/bookings/${paid}/reschedule`, {
        pickupAt: at(12, '09:30'),
      })
      .expect(409);
    expect(res.body).toMatchObject({
      code: 'RESCHEDULE_LIMIT',
      message:
        'This booking has been rescheduled 2 times already; contact support',
    });
    await as(ops)
      .post(`/api/v1/admin/bookings/${paid}/reschedule`, {
        pickupAt: at(12, '23:30'),
      })
      .expect(400); // a reason is required
    const staff = await as(ops)
      .post(`/api/v1/admin/bookings/${paid}/reschedule`, {
        pickupAt: at(12, '23:30'),
        reason: 'Customer called',
        keepFare: true,
      })
      .expect(200);
    expect(staff.body).toMatchObject({
      total: 1764,
      difference: 0,
      amountDue: 0,
    });
    const changes = await as(ops)
      .get(`/api/v1/admin/bookings/${paid}/changes`)
      .expect(200);
    expect(changes.body.changes[0]).toMatchObject({
      reason: 'Customer called',
      new: expect.objectContaining({ keptFare: true }),
      by: { type: 'staff', name: 'operations_executive' },
    });
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.reason, 'Customer called'));
    expect(audit).toMatchObject({
      action: 'bookings.edit',
      module: 'bookings',
    });
  });

  it('closes rescheduling at the cut-off before pickup', async () => {
    const soon = await book(new Date(Date.now() + 3 * 3_600_000).toISOString());
    const closed = await as(customer)
      .post(`/api/v1/bookings/${soon}/reschedule`, {
        pickupAt: at(15, '10:00'),
      })
      .expect(409);
    expect(closed.body).toMatchObject({
      code: 'RESCHEDULE_CLOSED',
      message: 'Rescheduling closes 4 hours before pickup; contact support',
    });
    const later = await book(at(16, '10:00'));
    const tooSoon = await as(customer)
      .post(`/api/v1/bookings/${later}/reschedule`, {
        pickupAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(400);
    expect(tooSoon.body.code).toBe('PICKUP_TOO_SOON');
    const same = await as(customer)
      .post(`/api/v1/bookings/${later}/reschedule`, {
        pickupAt: at(16, '10:00'),
      })
      .expect(400);
    expect(same.body.code).toBe('SAME_TIME');
    await as(other)
      .post(`/api/v1/bookings/${later}/reschedule`, {
        pickupAt: at(17, '10:00'),
      })
      .expect(404);

    // Unpaid: the new fare is what will be charged.
    const res = await as(customer)
      .post(`/api/v1/bookings/${later}/reschedule`, {
        pickupAt: at(16, '22:30'),
      })
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'pending_payment',
      total: 2079,
      amountDue: 0,
    });
    const order = await pay(later);
    expect(order.amount).toBe(2079);
  });

  it('keeps an assigned driver who is free at the new time; they confirm again', async () => {
    const reference = await assigned(at(20, '10:00'));
    await as(pair.token)
      .post(`/api/v1/driver/trips/${reference}/confirm`)
      .expect(200);
    expect(await tripOf(reference)).toBe('confirmed');
    const res = await as(customer)
      .post(`/api/v1/bookings/${reference}/reschedule`, {
        pickupAt: at(20, '14:00'),
      })
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'driver_assigned',
      driver: 'driver_kept',
      total: 1764,
    });
    expect(await tripOf(reference)).toBe('assigned');
    await as(pair.token)
      .post(`/api/v1/driver/trips/${reference}/confirm`)
      .expect(200);
  });

  it('releases a driver who is busy at the new time, for the vendor to assign another', async () => {
    const first = await assigned(at(25, '10:00'));
    const second = await assigned(at(27, '10:00'));
    const res = await as(customer)
      .post(`/api/v1/bookings/${second}/reschedule`, {
        pickupAt: at(25, '11:00'),
      })
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'vendor_accepted',
      driver: 'driver_released',
    });
    expect(await statusOf(second)).toBe('vendor_accepted');
    expect(await tripOf(second)).toBe('cancelled');
    expect(await statusOf(first)).toBe('driver_assigned');
  });

  it('cannot reschedule once the driver has set off', async () => {
    const reference = await assigned(at(30, '10:00'));
    await as(pair.token)
      .post(`/api/v1/driver/trips/${reference}/en-route`)
      .expect(200);
    const res = await as(customer)
      .post(`/api/v1/bookings/${reference}/reschedule`, {
        pickupAt: at(31, '10:00'),
      })
      .expect(409);
    expect(res.body.code).toBe('DRIVER_ON_THE_WAY');
  });

  it('updates passenger details; Operations can change the passenger count within the seats', async () => {
    const reference = await book(at(35, '10:00'));
    const res = await as(customer)
      .patch(`/api/v1/bookings/${reference}`, {
        passengerName: 'Lakshmi',
        passengerMobile: '+919000001199',
        specialNotes: 'Two suitcases',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      passengerName: 'Lakshmi',
      passengerMobile: '+919000001199',
      specialNotes: 'Two suitcases',
    });
    expect(res.body.changes[0]).toMatchObject({
      kind: 'details',
      previous: { passengerName: 'Ravi Kumar' },
      new: { passengerName: 'Lakshmi' },
    });
    const nothing = await as(customer)
      .patch(`/api/v1/bookings/${reference}`, { passengerName: 'Lakshmi' })
      .expect(400);
    expect(nothing.body.code).toBe('NOTHING_TO_CHANGE');
    await as(customer)
      .patch(`/api/v1/bookings/${reference}`, { passengers: 3 })
      .expect(400);
    const tooMany = await as(ops)
      .patch(`/api/v1/admin/bookings/${reference}`, {
        passengers: 5,
        reason: 'Phone call',
      })
      .expect(400);
    expect(tooMany.body.code).toBe('TOO_MANY_PASSENGERS');
    const ok = await as(ops)
      .patch(`/api/v1/admin/bookings/${reference}`, {
        passengers: 3,
        reason: 'Phone call',
      })
      .expect(200);
    expect(ok.body.passengers).toBe(3);
    const rows = await db.select().from(bookingChanges);
    expect(rows.filter((r) => r.kind === 'details')).toHaveLength(2);
  });

  it('lets Super Admin set the cut-off and the limit', async () => {
    const res = await as(superAdmin)
      .patch('/api/v1/admin/settings', {
        rescheduleCutoffHours: 12,
        maxReschedules: 1,
      })
      .expect(200);
    expect(res.body).toMatchObject({
      rescheduleCutoffHours: 12,
      maxReschedules: 1,
    });
    const reference = await book(
      new Date(Date.now() + 10 * 3_600_000).toISOString(),
    );
    const closed = await as(customer)
      .post(`/api/v1/bookings/${reference}/reschedule`, {
        pickupAt: at(40, '10:00'),
      })
      .expect(409);
    expect(closed.body.message).toBe(
      'Rescheduling closes 12 hours before pickup; contact support',
    );
  });
});
