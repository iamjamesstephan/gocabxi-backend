import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export class PaymentsNotConfiguredError extends Error {
  constructor() {
    super('Payments are not configured');
  }
}
 
export class GatewayError extends Error {}

/** Constant-time comparison of two hex HMACs. */
function sameHex(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Checkout's success callback: `razorpay_signature` must be
 * HMAC-SHA256(`order_id|payment_id`, key secret).
 */
export function isValidPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  const expected = createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  return sameHex(expected, signature);
}

/** Webhooks: `X-Razorpay-Signature` must be HMAC-SHA256(raw body, webhook secret). */
export function isValidWebhookSignature(
  rawBody: Buffer,
  signature: string,
  webhookSecret: string,
): boolean {
  const expected = createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');
  return sameHex(expected, signature);
}

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

/**
 * Razorpay's Orders API. Keys come from RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET
 * (test keys start with `rzp_test_`); the secret never leaves the server.
 */
@Injectable()
export class RazorpayClient {
  private readonly logger = new Logger('Razorpay');

  constructor(private readonly config: ConfigService) {}

  /** The public key id, sent to the app for Checkout. */
  keyId(): string {
    const keyId = this.config.get<string>('RAZORPAY_KEY_ID');
    if (!keyId) throw new PaymentsNotConfiguredError();
    return keyId;
  }

  keySecret(): string {
    const secret = this.config.get<string>('RAZORPAY_KEY_SECRET');
    if (!secret) throw new PaymentsNotConfiguredError();
    return secret;
  }

  webhookSecret(): string | undefined {
    return this.config.get<string>('RAZORPAY_WEBHOOK_SECRET') || undefined;
  }

  async createOrder(input: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
  }): Promise<RazorpayOrder> {
    const auth = Buffer.from(`${this.keyId()}:${this.keySecret()}`).toString(
      'base64',
    );
    let res: Response;
    try {
      res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: input.amountPaise,
          currency: 'INR',
          receipt: input.receipt,
          notes: input.notes,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new GatewayError(
        `Razorpay unreachable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const body = (await res.json().catch(() => ({}))) as RazorpayOrder & {
      error?: { description?: string };
    };
    if (!res.ok || !body.id) {
      const reason = body.error?.description ?? `HTTP ${res.status}`;
      this.logger.error(`Order for ${input.receipt} failed: ${reason}`);
      throw new GatewayError(reason);
    }
    return body;
  }
}
