import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  bookingOffers,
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
} from '../src/database/schema.js';
import { DispatchService } from '../src/dispatch/dispatch.service.js';
import { DistanceService } from '../src/maps/distance.service.js';
import { RazorpayClient } from '../src/payments/razorpay.client.js';
import { istDate } from '../src/quotes/trip-days.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const KEY_SECRET = 'rzp_test_secret';
const FUTURE = istDate(new Date(Date.now() + 700 * 86_400_000));

class FakeRazorpay {
  orders = 0;
  keyId = () => 'rzp_test_key';
  keySecret = () => KEY_SECRET;
  webhookSecret = () => 'whsec';
  async createOrder(input: { amountPaise: number; receipt: string }) {
    return {
      id: `order_${++this.orders}`,
      amount: input.amountPaise,
      currency: 'INR',
      receipt: input.receipt,
      status: 'created',
    };
  }
  async createRefund() {
    return {
      id: 'rfnd_x',
      payment_id: 'p',
      amount: 1,
      status: 'processed' as const,
    };
  }
  async listRefunds() {
    return [];
  }
}

interface Fleet {
  token: string;
  vendorId: string;
  pairs: { driverId: string; vehicleId: string }[];
}

describe('Dispatch (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  const sms = new FakeSms();
  let chennai: string;
  let sedan: string;
  let oneWay: string;
  let customer: string;
  let admin: string;
  let ops: string;
  let finance: string;
  let a: Fleet; // 3 drivers + vehicles
  let b: Fleet; // 1 driver + vehicle
  let seq = 0;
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

  /** An active vendor covering Chennai one-way sedans, with `size` mapped driver/vehicle pairs. */
  const fleet = async (
    code: string,
    ownerMobile: string,
    size: number,
  ): Promise<Fleet> => {
    const [owner] = await db
      .insert(users)
      .values({ fullName: code, mobile: ownerMobile })
      .returning({ id: users.id });
    const [vendor] = await db
      .insert(vendors)
      .values({
        code,
        displayName: code,
        contactName: code,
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
    const token = await otpSignIn(ownerMobile);
    const pairs = [];
    for (let i = 0; i < size; i++) {
      const n = ++seq;
      const driver = await as(token)
        .post('/api/v1/vendor/drivers', {
          fullName: `${code} driver ${i + 1}`,
          mobile: `+9190000${String(9000 + n).padStart(5, '0')}`,
          licenseNumber: `TN${String(10_000_000_000 + n)}`,
          licenseCategory: 'LMV-TR',
          licenseExpiry: FUTURE,
        })
        .expect(201);
      const vehicle = await as(token)
        .post('/api/v1/vendor/vehicles', {
          registrationNumber: `TN0${(n % 9) + 1}AB${String(1000 + n)}`,
          make: 'Maruti Suzuki',
          model: 'Dzire',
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
      await as(token)
        .post(`/api/v1/vendor/drivers/${driver.body.id}/vehicles`, {
          vehicleId: vehicle.body.id,
        })
        .expect(200);
      pairs.push({ driverId: driver.body.id, vehicleId: vehicle.body.id });
    }
    return { token, vendorId: vendor.id, pairs };
  };

  /** A paid one-way booking (pickup `hoursAhead` from now); returns its reference. */
  const paidBooking = async (hoursAhead = 48) => {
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
    return reference;
  };

  const status = async (reference: string) =>
    (
      await db
        .select({ status: bookings.status })
        .from(bookings)
        .where(eq(bookings.reference, reference))
    )[0].status;
  const openOffer = async (fl: Fleet, reference: string) => {
    const res = await as(fl.token).get('/api/v1/vendor/offers').expect(200);
    return res.body.find(
      (o: any) =>
        o.booking.reference === reference &&
        ['offered', 'accepted'].includes(o.offerStatus),
    );
  };

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(sms, [
      [
        DistanceService,
        { drivingKm: async () => ({ km: 140, source: 'google' }) },
      ],
      [RazorpayClient, new FakeRazorpay()],
    ]));
    [{ id: oneWay }] = await db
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
    admin = await staff('+919000000901', 'admin');
    ops = await staff('+919000000902', 'operations_executive');
    finance = await staff('+919000000903', 'finance');
    customer = await otpSignIn('+919000000910', 'Ravi Kumar');
    a = await fleet('VND-AAAAAA', '+919000000920', 3);
    b = await fleet('VND-BBBBBB', '+919000000930', 1);
  });

  afterAll(async () => {
    await close();
  });

  describe('offer flow', () => {
    let reference: string;

    it('offers a paid booking to the vendor with the most assignable vehicles', async () => {
      reference = await paidBooking();
      expect(await status(reference)).toBe('vendor_offered');
      const offer = await openOffer(a, reference);
      expect(offer).toMatchObject({
        offerStatus: 'offered',
        booking: {
          reference,
          passengers: 1,
          passenger: { name: 'Ravi Kumar' },
        },
      });
      expect(offer.booking.passenger.mobile).toBeUndefined(); // until accepted
      const minutes =
        (new Date(offer.respondBy).getTime() -
          new Date(offer.offeredAt).getTime()) /
        60_000;
      expect(Math.round(minutes)).toBe(15);
      await as(b.token)
        .get(`/api/v1/vendor/offers/${offer.offerId}`)
        .expect(404);
    });

    it('moves on to the next vendor when one rejects', async () => {
      const offer = await openOffer(a, reference);
      await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/reject`)
        .expect(400);
      await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/reject`, {
          reason: 'All cars busy',
        })
        .expect(200);
      expect(await status(reference)).toBe('vendor_offered');
      expect(await openOffer(b, reference)).toMatchObject({
        offerStatus: 'offered',
      });
    });

    it('expires an unanswered offer and, with no vendor left, queues it for Operations', async () => {
      const offer = await openOffer(b, reference);
      await db
        .update(bookingOffers)
        .set({ respondBy: new Date(Date.now() - 1000) })
        .where(eq(bookingOffers.id, offer.offerId));
      await as(b.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/accept`)
        .expect(409);
      expect(await app.get(DispatchService).sweepExpired()).toBe(1);
      expect(await status(reference)).toBe('confirmed');
      const queue = await as(ops)
        .get('/api/v1/admin/dispatch/queue')
        .expect(200);
      expect(queue.body.map((q: any) => q.reference)).toContain(reference);
    });

    it('lets Operations offer to a chosen vendor; acceptance reveals the passenger contact', async () => {
      await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/dispatch/offer`, {
          vendorId: a.vendorId,
          reason: 'Called the vendor',
        })
        .expect(200);
      const offer = await openOffer(a, reference);
      const accepted = await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/accept`)
        .expect(200);
      expect(accepted.body).toMatchObject({
        offerStatus: 'accepted',
        booking: {
          status: 'vendor_accepted',
          passenger: { mobile: '+919000000910' },
        },
      });
    });

    it('assigns only a mapped, assignable pair, then shows the driver to the customer', async () => {
      const offer = await openOffer(a, reference);
      const unmapped = await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, {
          driverId: a.pairs[0].driverId,
          vehicleId: a.pairs[1].vehicleId,
        })
        .expect(409);
      expect(unmapped.body.message).toBe(
        'Cannot assign: the driver is not mapped to this vehicle',
      );
      await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, {
          driverId: b.pairs[0].driverId,
          vehicleId: b.pairs[0].vehicleId,
        })
        .expect(400); // another vendor's driver (BR-005)

      const res = await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, a.pairs[0])
        .expect(200);
      expect(res.body.booking.status).toBe('driver_assigned');

      const seen = await as(customer)
        .get(`/api/v1/bookings/${reference}`)
        .expect(200);
      expect(seen.body.assignment).toMatchObject({
        driver: { name: 'VND-AAAAAA driver 1' },
        vehicle: { make: 'Maruti Suzuki', model: 'Dzire' },
      });
    });

    it("lists the trip in the driver's app with the passenger contact", async () => {
      const driverMobile = (
        await db
          .select()
          .from(users)
          .where(eq(users.fullName, 'VND-AAAAAA driver 1'))
      )[0].mobile;
      const driver = await otpSignIn(driverMobile);
      const trips = await as(driver).get('/api/v1/driver/trips').expect(200);
      expect(trips.body).toEqual([
        expect.objectContaining({
          reference,
          passenger: { name: 'Ravi Kumar', mobile: '+919000000910' },
        }),
      ]);
    });

    it('refuses an overlapping trip for the same driver, and reassigns with a reason', async () => {
      const second = await paidBooking(49); // overlaps the first trip
      // Vendor A ranks first again: it has the most assignable vehicles.
      const offer = await openOffer(a, second);
      expect(offer).toMatchObject({ offerStatus: 'offered' });
      await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/accept`)
        .expect(200);
      const clash = await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, a.pairs[0])
        .expect(409);
      expect(clash.body.message).toBe(
        `Cannot assign: the driver is on ${reference} at that time`,
      );
      await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/assign`, a.pairs[2])
        .expect(200);

      const first = await openOffer(a, reference);
      await as(a.token)
        .post(`/api/v1/vendor/offers/${first.offerId}/reassign`, a.pairs[1])
        .expect(400);
      await as(a.token)
        .post(`/api/v1/vendor/offers/${first.offerId}/reassign`, {
          ...a.pairs[1],
          reason: 'Driver unwell',
        })
        .expect(200);
      const view = await as(ops)
        .get(`/api/v1/admin/bookings/${reference}/dispatch`)
        .expect(200);
      expect(
        view.body.assignments.map((x: any) => [x.driverId, x.active]),
      ).toEqual([
        [a.pairs[0].driverId, false],
        [a.pairs[1].driverId, true],
      ]);
    });

    it('releases the vendor and driver when the customer cancels', async () => {
      await as(customer)
        .post(`/api/v1/bookings/${reference}/cancel`)
        .expect(200);
      const view = await as(ops)
        .get(`/api/v1/admin/bookings/${reference}/dispatch`)
        .expect(200);
      expect(view.body.offers.at(-1)).toMatchObject({
        status: 'withdrawn',
        reason: 'Booking cancelled',
      });
      expect(view.body.assignments.every((x: any) => !x.active)).toBe(true);
    });
  });

  describe('recovery and overrides', () => {
    it('re-offers a booking the vendor releases', async () => {
      const reference = await paidBooking(120);
      const offer = await openOffer(a, reference);
      await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/accept`)
        .expect(200);
      await as(a.token)
        .post(`/api/v1/vendor/offers/${offer.offerId}/release`, {
          reason: 'No driver free',
        })
        .expect(200);
      expect(await openOffer(b, reference)).toMatchObject({
        offerStatus: 'offered',
      });
    });

    it('lets Operations assign a driver directly', async () => {
      const reference = await paidBooking(200);
      await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/dispatch/assign`, b.pairs[0])
        .expect(400); // reason required
      const res = await as(ops)
        .post(`/api/v1/admin/bookings/${reference}/dispatch/assign`, {
          ...b.pairs[0],
          reason: 'VIP customer',
        })
        .expect(200);
      expect(res.body.status).toBe('driver_assigned');
      expect(res.body.offers.at(-1)).toMatchObject({
        vendorId: b.vendorId,
        status: 'accepted',
      });
      expect(await openOffer(b, reference)).toMatchObject({
        offerStatus: 'accepted',
      });
    });

    it('checks permissions', async () => {
      await as(customer).get('/api/v1/vendor/offers').expect(403);
      await as(finance).get('/api/v1/admin/dispatch/queue').expect(403);
      await as(admin).get('/api/v1/vendor/offers').expect(404); // staff have no vendor
    });
  });
});
