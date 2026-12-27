import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import {
  GatewayError,
  isValidPaymentSignature,
  isValidWebhookSignature,
  PaymentsNotConfiguredError,
  RazorpayClient,
} from './razorpay.client.js';

const config = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

describe('Razorpay signatures', () => {
  const secret = 'test_secret';
  const sign = (data: string | Buffer, key = secret) =>
    createHmac('sha256', key).update(data).digest('hex');

  it('accepts a correct checkout signature and rejects anything else', () => {
    const good = sign('order_1|pay_1');
    expect(isValidPaymentSignature('order_1', 'pay_1', good, secret)).toBe(
      true,
    );
    expect(isValidPaymentSignature('order_1', 'pay_2', good, secret)).toBe(
      false,
    );
    expect(isValidPaymentSignature('order_1', 'pay_1', good, 'other')).toBe(
      false,
    );
    expect(isValidPaymentSignature('order_1', 'pay_1', 'short', secret)).toBe(
      false,
    );
  });

  it('checks webhooks against the exact raw body', () => {
    const body = Buffer.from('{"event":"payment.captured"}');
    const good = sign(body);
    expect(isValidWebhookSignature(body, good, secret)).toBe(true);
    expect(
      isValidWebhookSignature(
        Buffer.from('{"event": "payment.captured"}'),
        good,
        secret,
      ),
    ).toBe(false);
  });
});

describe('RazorpayClient', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const keys = { RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 'sec' };

  it('creates an order with basic auth, in paise', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'order_X',
          amount: 378_000,
          currency: 'INR',
          receipt: 'GCX-AAAAAA',
          status: 'created',
        }),
      ),
    );
    const order = await new RazorpayClient(config(keys)).createOrder({
      amountPaise: 378_000,
      receipt: 'GCX-AAAAAA',
      notes: { bookingId: 'b1' },
    });
    expect(order.id).toBe('order_X');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.razorpay.com/v1/orders');
    expect(init.headers.Authorization).toBe(
      `Basic ${Buffer.from('rzp_test_abc:sec').toString('base64')}`,
    );
    expect(JSON.parse(init.body)).toEqual({
      amount: 378_000,
      currency: 'INR',
      receipt: 'GCX-AAAAAA',
      notes: { bookingId: 'b1' },
    });
  });

  it('reports gateway errors and missing keys', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ error: { description: 'Authentication failed' } }),
        {
          status: 401,
        },
      ),
    );
    await expect(
      new RazorpayClient(config(keys)).createOrder({
        amountPaise: 100,
        receipt: 'r',
        notes: {},
      }),
    ).rejects.toThrow(GatewayError);
    expect(() => new RazorpayClient(config({})).keyId()).toThrow(
      PaymentsNotConfiguredError,
    );
  });

  it('refunds a payment and lists its refunds', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'rfnd_1',
          payment_id: 'pay_1',
          amount: 2_835_00,
          status: 'processed',
        }),
      ),
    );
    const client = new RazorpayClient(config(keys));
    const refund = await client.createRefund({
      gatewayPaymentId: 'pay_1',
      amountPaise: 283_500,
      notes: { refund_id: 'r1' },
    });
    expect(refund.id).toBe('rfnd_1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.razorpay.com/v1/payments/pay_1/refund');
    expect(JSON.parse(init.body)).toEqual({
      amount: 283_500,
      speed: 'normal',
      notes: { refund_id: 'r1' },
    });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [{ id: 'rfnd_1' }] })),
    );
    expect(await client.listRefunds('pay_1')).toEqual([{ id: 'rfnd_1' }]);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.razorpay.com/v1/payments/pay_1/refunds',
    );
  });
});
