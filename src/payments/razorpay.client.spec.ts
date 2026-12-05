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
});
