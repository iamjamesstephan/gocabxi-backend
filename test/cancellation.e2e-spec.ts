import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  bookings,
  cities,
  cityServiceTypes,
  payments,
  pricingRules,
  refunds,
  roles,
  serviceTypes,
  userRoles,
  users,
  vehicleCategories,
} from '../src/database/schema.js';
import { DistanceService } from '../src/maps/distance.service.js';
import {
  GatewayError,
  RazorpayClient,
  type RazorpayRefund,
} from '../src/payments/razorpay.client.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const KEY_SECRET = 'rzp_test_secret';
const WEBHOOK_SECRET = 'whsec_test';

/** Razorpay stand-in with refunds. */
class FakeRazorpay {
  orders = 0;
  refundCalls = 0;
  /** 'ok' | 'fail' (refused) | 'lost' (made, but the answer never arrives). */
  refundMode: 'ok' | 'fail' | 'lost' = 'ok';
  refundStatus: RazorpayRefund['status'] = 'processed';
  made: RazorpayRefund[] = [];
  keyId() {
    return 'rzp_test_key';
  }
  keySecret() {
    return KEY_SECRET;
  }
  webhookSecret() {
    return WEBHOOK_SECRET;
  }
  async createOrder(input: { amountPaise: number; receipt: string }) {
    this.orders++;
    return {
      id: `order_${this.orders}`,
      amount: input.amountPaise,
      currency: 'INR',
      receipt: input.receipt,
      status: 'created',
    };
  }
  async createRefund(input: {
    gatewayPaymentId: string;
    amountPaise: number;
    notes: Record<string, string>;
  }) {
    this.refundCalls++;
    if (this.refundMode === 'fail')
      throw new GatewayError('Insufficient balance');
    const refund: RazorpayRefund = {
      id: `rfnd_${this.made.length + 1}`,
      payment_id: input.gatewayPaymentId,
      amount: input.amountPaise,
      status: this.refundStatus,
      notes: input.notes,
    };
    this.made.push(refund);
    if (this.refundMode === 'lost')
      throw new GatewayError('Razorpay unreachable: timeout');
    return refund;
  }
  async listRefunds(gatewayPaymentId: string) {
    return this.made.filter((r) => r.payment_id === gatewayPaymentId);
  }
}

describe('Cancellation and refunds (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  let chennai: string;
  let sedan: string;
  let ravi: string;
  let admin: string;
  let ops: string;
  let finance: string;
  let paymentSeq = 0;
  const razorpay = new FakeRazorpay();
  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const userWithRole = async (mobile: string, roleKey: string) => {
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

  /** A booking for Ravi with pickup `hoursAhead` from now (fare ₹3,780). */
  const newBooking = async (hoursAhead = 48) => {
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
    const booking = await http()
      .post('/api/v1/bookings')
      .set(auth(ravi))
      .send({ quoteId: quote.body.id, vehicleCategoryId: sedan })
      .expect(201);
    return booking.body.reference as string;
  };

  /** Pays a booking through the verified checkout flow. */
  const pay = async (reference: string) => {
    const order = await http()
      .post(`/api/v1/bookings/${reference}/payments`)
      .set(auth(ravi))
      .expect(201);
    const paymentId = `pay_${++paymentSeq}`;
    await http()
      .post('/api/v1/payments/verify')
      .set(auth(ravi))
      .send({
        razorpayOrderId: order.body.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: createHmac('sha256', KEY_SECRET)
          .update(`${order.body.orderId}|${paymentId}`)
          .digest('hex'),
      })
      .expect(200);
    return { orderId: order.body.orderId as string, paymentId };
  };

  const cancel = (reference: string) =>
    http()
      .post(`/api/v1/bookings/${reference}/cancel`)
      .set(auth(ravi))
      .send({});

  const refundsOf = async (reference: string) => {
    const [b] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.reference, reference));
    return db.select().from(refunds).where(eq(refunds.bookingId, b.id));
  };
  const paymentStatus = async (paymentId: string) =>
    (
      await db
        .select({ status: payments.status })
        .from(payments)
        .where(eq(payments.gatewayPaymentId, paymentId))
    )[0].status;

  beforeAll(async () => {
    ({ app, db, close } = await createTestApp(new FakeSms(), [
      [
        DistanceService,
        { drivingKm: async () => ({ km: 300, source: 'google' }) },
      ],
      [RazorpayClient, razorpay],
    ]));
    const [oneWay] = await db
      .select({ id: serviceTypes.id })
      .from(serviceTypes)
      .where(eq(serviceTypes.key, 'one_way'));
    [{ id: chennai }] = await db
      .insert(cities)
      .values({ name: 'Chennai', state: 'Tamil Nadu' })
      .returning({ id: cities.id });
    await db
      .insert(cityServiceTypes)
      .values({ cityId: chennai, serviceTypeId: oneWay.id });
    [{ id: sedan }] = await db
      .insert(vehicleCategories)
      .values({ name: 'Sedan', seatingCapacity: 4 })
      .returning({ id: vehicleCategories.id });
    await db.insert(pricingRules).values({
      name: 'Sedan one way',
      serviceTypeId: oneWay.id,
      vehicleCategoryId: sedan,
      method: 'per_km',
      perKmPaise: 1_200,
    });
    ravi = await userWithRole('+919000000601', 'customer');
    admin = await userWithRole('+919000000602', 'admin');
    ops = await userWithRole('+919000000603', 'operations_executive');
    finance = await userWithRole('+919000000604', 'finance');
  });

  afterAll(async () => {
    await close();
  });

  beforeEach(() => {
    razorpay.refundMode = 'ok';
    razorpay.refundStatus = 'processed';
  });

  it('seeds a default policy and shows it publicly', async () => {
    const res = await http().get('/api/v1/cancellation-policies').expect(200);
    expect(res.body).toEqual([
      expect.objectContaining({
        name: 'Standard cancellation policy',
        serviceType: null,
        windows: [
          { minHoursBefore: 24, chargePercent: 0, fixedCharge: 0 },
          { minHoursBefore: 2, chargePercent: 25, fixedCharge: 0 },
          { minHoursBefore: 0, chargePercent: 50, fixedCharge: 0 },
        ],
        noShowChargePercent: 100,
      }),
    ]);
  });

  it('cancels an unpaid booking at no charge', async () => {
    const reference = await newBooking(5);
    const quote = await http()
      .get(`/api/v1/bookings/${reference}/cancellation`)
      .set(auth(ravi))
      .expect(200);
    expect(quote.body).toMatchObject({
      cancellable: true,
      paid: 0,
      charge: 0,
      refund: 0,
    });
    const res = await cancel(reference).expect(200);
    expect(res.body).toMatchObject({
      status: 'cancelled',
      cancellationCharge: null,
    });
    expect(await refundsOf(reference)).toHaveLength(0);
  });

  it('refunds in full a day or more ahead', async () => {
    const reference = await newBooking(48);
    const { paymentId } = await pay(reference);
    const quote = await http()
      .get(`/api/v1/bookings/${reference}/cancellation`)
      .set(auth(ravi))
      .expect(200);
    expect(quote.body).toMatchObject({ paid: 3780, charge: 0, refund: 3780 });

    const res = await cancel(reference).expect(200);
    expect(res.body.cancellationCharge).toBe(0);
    const [refund] = await refundsOf(reference);
    expect(refund).toMatchObject({
      amountPaise: 378_000,
      status: 'processed',
      gatewayRefundId: expect.stringMatching(/^rfnd_/),
    });
    expect(await paymentStatus(paymentId)).toBe('refunded');

    const list = await http()
      .get(`/api/v1/bookings/${reference}/payments`)
      .set(auth(ravi))
      .expect(200);
    expect(list.body[0].refunds).toEqual([
      expect.objectContaining({ amount: 3780, status: 'processed' }),
    ]);
  });

  it('keeps the window charge closer to pickup and refunds the rest', async () => {
    const reference = await newBooking(5);
    const { paymentId } = await pay(reference);
    const quote = await http()
      .get(`/api/v1/bookings/${reference}/cancellation`)
      .set(auth(ravi))
      .expect(200);
    // 25% of 3780 = 945
    expect(quote.body).toMatchObject({
      charge: 945,
      refund: 2835,
      chargePercent: 25,
    });
    const res = await cancel(reference).expect(200);
    expect(res.body.cancellationCharge).toBe(945);
    const [refund] = await refundsOf(reference);
    expect(refund.amountPaise).toBe(283_500);
    expect(await paymentStatus(paymentId)).toBe('partially_refunded');
  });

  it("uses a service's own policy over the default, from its effective date", async () => {
    const own = await http()
      .post('/api/v1/admin/cancellation-policies')
      .set(auth(admin))
      .send({
        name: 'One way: 10% always',
        serviceType: 'one_way',
        windows: [{ minHoursBefore: 0, chargePercent: 10 }],
      })
      .expect(201);
    await http()
      .post('/api/v1/admin/cancellation-policies')
      .set(auth(admin))
      .send({
        name: 'One way next year',
        serviceType: 'one_way',
        windows: [{ minHoursBefore: 0, chargePercent: 90 }],
        effectiveFrom: new Date(Date.now() + 365 * 86_400_000).toISOString(),
      })
      .expect(201);

    const reference = await newBooking(5);
    await pay(reference);
    const quote = await http()
      .get(`/api/v1/bookings/${reference}/cancellation`)
      .set(auth(ravi))
      .expect(200);
    expect(quote.body).toMatchObject({
      chargePercent: 10,
      charge: 378,
      refund: 3402,
    });
    await cancel(reference).expect(200);

    // Withdrawn: the default policy applies again.
    const off = await http()
      .patch(`/api/v1/admin/cancellation-policies/${own.body.id}`)
      .set(auth(admin))
      .send({ isActive: false })
      .expect(200);
    expect(off.body.isActive).toBe(false);
  });

  it('lets staff cancel with a full refund, or with the no-show charge', async () => {
    const full = await newBooking(5);
    await pay(full);
    const res = await http()
      .post(`/api/v1/admin/bookings/${full}/status`)
      .set(auth(ops))
      .send({ status: 'cancelled', reason: 'No vendor available' })
      .expect(200);
    expect(res.body.cancellationCharge).toBe(0);
    expect((await refundsOf(full))[0].amountPaise).toBe(378_000);

    const noShow = await newBooking(5);
    await pay(noShow);
    const ns = await http()
      .post(`/api/v1/admin/bookings/${noShow}/status`)
      .set(auth(ops))
      .send({
        status: 'cancelled',
        reason: 'Customer did not turn up',
        cancellationCharge: 'no_show',
      })
      .expect(200);
    expect(ns.body.cancellationCharge).toBe(3780);
    expect(await refundsOf(noShow)).toHaveLength(0);
  });

  it('keeps a refused refund for Finance to retry', async () => {
    const reference = await newBooking(48);
    await pay(reference);
    razorpay.refundMode = 'fail';
    await cancel(reference).expect(200); // the cancellation itself succeeds
    const [failed] = await refundsOf(reference);
    expect(failed).toMatchObject({
      status: 'failed',
      failureReason: 'Insufficient balance',
    });

    const listed = await http()
      .get('/api/v1/admin/refunds?status=failed')
      .set(auth(finance))
      .expect(200);
    expect(listed.body.map((r: any) => r.id)).toContain(failed.id);

    razorpay.refundMode = 'ok';
    const retried = await http()
      .post(`/api/v1/admin/refunds/${failed.id}/retry`)
      .set(auth(finance))
      .expect(200);
    expect(retried.body).toMatchObject({ status: 'processed', attempts: 2 });
    await http()
      .post(`/api/v1/admin/refunds/${failed.id}/retry`)
      .set(auth(finance))
      .expect(409);
  });

  it('never refunds twice when the first answer was lost', async () => {
    const reference = await newBooking(48);
    await pay(reference);
    razorpay.refundMode = 'lost';
    await cancel(reference).expect(200);
    const [lost] = await refundsOf(reference);
    expect(lost.status).toBe('failed');

    razorpay.refundMode = 'ok';
    const calls = razorpay.refundCalls;
    const retried = await http()
      .post(`/api/v1/admin/refunds/${lost.id}/retry`)
      .set(auth(finance))
      .expect(200);
    expect(retried.body.status).toBe('processed');
    expect(razorpay.refundCalls).toBe(calls); // found the earlier refund instead
  });

  it('completes a pending refund from the refund.processed webhook', async () => {
    const reference = await newBooking(48);
    const { paymentId } = await pay(reference);
    razorpay.refundStatus = 'pending';
    await cancel(reference).expect(200);
    const [pending] = await refundsOf(reference);
    expect(pending.status).toBe('pending');
    expect(await paymentStatus(paymentId)).toBe('paid');

    const body = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: pending.gatewayRefundId,
            payment_id: paymentId,
            amount: pending.amountPaise,
            status: 'processed',
            notes: { refund_id: pending.id },
          },
        },
      },
    });
    const res = await http()
      .post('/api/v1/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Event-Id', 'evt_refund_1')
      .set(
        'X-Razorpay-Signature',
        createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex'),
      )
      .send(body)
      .expect(200);
    expect(res.body.status).toBe('processed');
    expect((await refundsOf(reference))[0].status).toBe('processed');
    expect(await paymentStatus(paymentId)).toBe('refunded');
  });

  it('refunds in full a payment that arrives after cancelling', async () => {
    const reference = await newBooking(48);
    const order = await http()
      .post(`/api/v1/bookings/${reference}/payments`)
      .set(auth(ravi))
      .expect(201);
    await cancel(reference).expect(200);
    const paymentId = 'pay_late';
    await http()
      .post('/api/v1/payments/verify')
      .set(auth(ravi))
      .send({
        razorpayOrderId: order.body.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: createHmac('sha256', KEY_SECRET)
          .update(`${order.body.orderId}|${paymentId}`)
          .digest('hex'),
      })
      .expect(200);
    const [refund] = await refundsOf(reference);
    expect(refund).toMatchObject({ amountPaise: 378_000, status: 'processed' });
  });

  it('validates policies and checks permissions', async () => {
    const bad = await http()
      .post('/api/v1/admin/cancellation-policies')
      .set(auth(admin))
      .send({
        name: 'Bad',
        windows: [{ minHoursBefore: 6, chargePercent: 20 }],
      })
      .expect(400);
    expect(bad.body.message).toContain(
      'A window with minHoursBefore 0 is required (up to pickup time)',
    );
    await http()
      .post('/api/v1/admin/cancellation-policies')
      .set(auth(finance))
      .send({ name: 'x', windows: [{ minHoursBefore: 0, chargePercent: 0 }] })
      .expect(403);
    await http().get('/api/v1/admin/refunds').set(auth(ops)).expect(403);
  });
});
