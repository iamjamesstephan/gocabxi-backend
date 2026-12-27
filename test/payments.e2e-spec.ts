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
  payments,
  pricingRules,
  roles,
  serviceTypes,
  userRoles,
  users,
  vehicleCategories,
} from '../src/database/schema.js';
import { DistanceService } from '../src/maps/distance.service.js';
import {
  PaymentsNotConfiguredError,
  RazorpayClient,
} from '../src/payments/razorpay.client.js';
import { createTestApp, fastHasher, FakeSms } from './test-app.js';

const PASSWORD = 'correct-horse-battery';
const KEY_SECRET = 'rzp_test_secret';
const WEBHOOK_SECRET = 'whsec_test';

/** Razorpay stand-in: real signature checks, fake orders. */
class FakeRazorpay {
  configured = true;
  orders = 0;
  keyId() {
    if (!this.configured) throw new PaymentsNotConfiguredError();
    return 'rzp_test_key';
  }
  keySecret() {
    if (!this.configured) throw new PaymentsNotConfiguredError();
    return KEY_SECRET;
  }
  webhookSecret() {
    return WEBHOOK_SECRET;
  }
  async createRefund(input: { gatewayPaymentId: string; amountPaise: number }) {
    return {
      id: `rfnd_${input.gatewayPaymentId}`,
      payment_id: input.gatewayPaymentId,
      amount: input.amountPaise,
      status: 'processed' as const,
    };
  }
  async listRefunds() {
    return [];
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
}

const checkoutSignature = (
  orderId: string,
  paymentId: string,
  secret = KEY_SECRET,
) =>
  createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

describe('Payments (e2e)', () => {
  let app: INestApplication<App>;
  let db: PgliteDatabase;
  let close: () => Promise<void>;
  let chennai: string;
  let sedan: string;
  let ravi: string;
  let meena: string;
  let finance: string;
  let ops: string;
  const razorpay = new FakeRazorpay();
  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const userWithRole = async (
    mobile: string,
    roleKey: string,
    fullName = roleKey,
  ) => {
    const [user] = await db
      .insert(users)
      .values({
        fullName,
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

  /** A fresh booking for `token` (₹3,780). */
  const newBooking = async (token: string) => {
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
        pickupAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      })
      .expect(201);
    const booking = await http()
      .post('/api/v1/bookings')
      .set(auth(token))
      .send({ quoteId: quote.body.id, vehicleCategoryId: sedan })
      .expect(201);
    return booking.body.reference as string;
  };

  const startPayment = (token: string, reference: string) =>
    http().post(`/api/v1/bookings/${reference}/payments`).set(auth(token));

  const webhook = (
    event: object,
    opts: { id?: string; secret?: string } = {},
  ) => {
    const body = JSON.stringify(event);
    const signature = createHmac('sha256', opts.secret ?? WEBHOOK_SECRET)
      .update(body)
      .digest('hex');
    const req = http()
      .post('/api/v1/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signature);
    if (opts.id) req.set('X-Razorpay-Event-Id', opts.id);
    return req.send(body);
  };
  const captured = (orderId: string, paymentId: string, amount = 378_000) => ({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: orderId,
          amount,
          method: 'upi',
          status: 'captured',
        },
      },
    },
  });
  const bookingStatus = async (reference: string) =>
    (
      await db
        .select({ status: bookings.status })
        .from(bookings)
        .where(eq(bookings.reference, reference))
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
    ravi = await userWithRole('+919000000501', 'customer', 'Ravi Kumar');
    meena = await userWithRole('+919000000502', 'customer', 'Meena');
    finance = await userWithRole('+919000000503', 'finance');
    ops = await userWithRole('+919000000504', 'operations_executive');
  });

  afterAll(async () => {
    await close();
  });

  describe('checkout', () => {
    let reference: string;
    let orderId: string;

    it('creates a Razorpay order for the locked fare and returns Checkout options', async () => {
      reference = await newBooking(ravi);
      const res = await startPayment(ravi, reference).expect(201);
      orderId = res.body.orderId;
      expect(res.body).toMatchObject({
        keyId: 'rzp_test_key',
        amount: 3780,
        amountPaise: 378_000,
        currency: 'INR',
        bookingReference: reference,
        prefill: { name: 'Ravi Kumar', contact: '+919000000501' },
      });
    });

    it('reuses the open order when payment is started again', async () => {
      const before = razorpay.orders;
      const res = await startPayment(ravi, reference).expect(201);
      expect(res.body.orderId).toBe(orderId);
      expect(razorpay.orders).toBe(before);
    });

    it('keeps other customers out', async () => {
      await startPayment(meena, reference).expect(404);
      await http()
        .post('/api/v1/payments/verify')
        .set(auth(meena))
        .send({
          razorpayOrderId: orderId,
          razorpayPaymentId: 'pay_1',
          razorpaySignature: checkoutSignature(orderId, 'pay_1'),
        })
        .expect(404);
    });

    it('rejects a forged success callback', async () => {
      await http()
        .post('/api/v1/payments/verify')
        .set(auth(ravi))
        .send({
          razorpayOrderId: orderId,
          razorpayPaymentId: 'pay_1',
          razorpaySignature: checkoutSignature(
            orderId,
            'pay_1',
            'wrong-secret',
          ),
        })
        .expect(400);
      expect(await bookingStatus(reference)).toBe('pending_payment');
    });

    it('confirms the booking on a verified payment, once', async () => {
      const body = {
        razorpayOrderId: orderId,
        razorpayPaymentId: 'pay_1',
        razorpaySignature: checkoutSignature(orderId, 'pay_1'),
      };
      const res = await http()
        .post('/api/v1/payments/verify')
        .set(auth(ravi))
        .send(body)
        .expect(200);
      expect(res.body).toMatchObject({
        bookingStatus: 'confirmed',
        payment: { status: 'paid', amount: 3780, gatewayPaymentId: 'pay_1' },
      });
      // Repeating it changes nothing.
      await http()
        .post('/api/v1/payments/verify')
        .set(auth(ravi))
        .send(body)
        .expect(200);

      const staffView = await http()
        .get(`/api/v1/admin/bookings/${reference}`)
        .set(auth(ops))
        .expect(200);
      expect(
        staffView.body.history.map((h: any) => [h.to, h.actorType]),
      ).toEqual([
        ['pending_payment', 'customer'],
        ['payment_confirmed', 'system'],
        ['confirmed', 'system'],
      ]);
    });

    it('cannot start payment for a booking that is no longer pending', async () => {
      await startPayment(ravi, reference).expect(409);
    });
  });

  describe('webhook', () => {
    it('rejects a bad signature', async () => {
      await webhook(captured('order_x', 'pay_x'), { secret: 'not-it' }).expect(
        400,
      );
    });

    it('confirms a booking when the app never came back, and ignores a redelivery', async () => {
      const reference = await newBooking(ravi);
      const { body } = await startPayment(ravi, reference).expect(201);

      const first = await webhook(captured(body.orderId, 'pay_w1'), {
        id: 'evt_1',
      }).expect(200);
      expect(first.body.status).toBe('processed');
      expect(await bookingStatus(reference)).toBe('confirmed');

      const again = await webhook(captured(body.orderId, 'pay_w1'), {
        id: 'evt_1',
      }).expect(200);
      expect(again.body.status).toBe('duplicate');

      const list = await http()
        .get(`/api/v1/bookings/${reference}/payments`)
        .set(auth(ravi))
        .expect(200);
      expect(list.body).toEqual([
        expect.objectContaining({
          status: 'paid',
          method: 'upi',
          amount: 3780,
        }),
      ]);
    });

    it('records a failed payment and leaves the booking awaiting payment', async () => {
      const reference = await newBooking(ravi);
      const { body } = await startPayment(ravi, reference).expect(201);
      await webhook(
        {
          event: 'payment.failed',
          payload: {
            payment: {
              entity: {
                id: 'pay_f1',
                order_id: body.orderId,
                amount: 378_000,
                error_description: 'Payment declined by bank',
              },
            },
          },
        },
        { id: 'evt_f1' },
      ).expect(200);
      const [p] = await db
        .select()
        .from(payments)
        .where(eq(payments.gatewayOrderId, body.orderId));
      expect(p).toMatchObject({
        status: 'failed',
        failureReason: 'Payment declined by bank',
      });
      expect(await bookingStatus(reference)).toBe('pending_payment');
    });

    it('does not confirm when the paid amount differs from the order', async () => {
      const reference = await newBooking(ravi);
      const { body } = await startPayment(ravi, reference).expect(201);
      await webhook(captured(body.orderId, 'pay_m1', 100), {
        id: 'evt_m1',
      }).expect(200);
      expect(await bookingStatus(reference)).toBe('pending_payment');
      const flags = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'payments.amount_mismatch'));
      expect(flags).toHaveLength(1);
    });

    it('flags a payment that arrives after the booking was cancelled, for refund', async () => {
      const reference = await newBooking(ravi);
      const { body } = await startPayment(ravi, reference).expect(201);
      await http()
        .post(`/api/v1/bookings/${reference}/cancel`)
        .set(auth(ravi))
        .send({})
        .expect(200);
      await webhook(captured(body.orderId, 'pay_c1'), { id: 'evt_c1' }).expect(
        200,
      );
      expect(await bookingStatus(reference)).toBe('cancelled');
      const [flag] = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'payments.refund_needed'));
      expect(flag.metadata).toMatchObject({
        bookingStatus: 'cancelled',
        gatewayPaymentId: 'pay_c1',
      });
    });
  });

  describe('staff and configuration', () => {
    it('lets Finance list payments; Operations has no access', async () => {
      const res = await http()
        .get('/api/v1/admin/payments?status=paid')
        .set(auth(finance))
        .expect(200);
      expect(res.body.length).toBeGreaterThanOrEqual(2);
      expect(res.body.every((p: any) => p.status === 'paid')).toBe(true);
      await http().get('/api/v1/admin/payments').set(auth(ops)).expect(403);
    });

    it('answers 503 when Razorpay keys are not set', async () => {
      const reference = await newBooking(ravi);
      razorpay.configured = false;
      try {
        const res = await startPayment(ravi, reference).expect(503);
        expect(res.body.message).toBe('Online payment is not available');
      } finally {
        razorpay.configured = true;
      }
    });
  });
});
