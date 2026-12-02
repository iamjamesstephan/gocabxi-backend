import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module.js';
import { SmsService } from '../sms/sms.service.js';

export const OTP_TTL_SECONDS = 5 * 60;
export const OTP_RESEND_SECONDS = 30;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_PER_MOBILE_PER_HOUR = 5;
export const OTP_MAX_PER_IP_PER_HOUR = 20;

export class OtpRateLimitError extends Error {
  constructor(readonly retryAfter: number) {
    super('Too many OTP requests');
  }
}

export type OtpCheck =
  | { ok: true }
  | { ok: false; reason: 'expired' | 'wrong_code' | 'too_many_attempts' };

interface StoredOtp {
  salt: string;
  hash: string;
}

const hashCode = (salt: string, code: string) =>
  createHash('sha256').update(`${salt}:${code}`).digest('hex');

/**
 * One-time codes for mobile sign-in (SRS CUS-WEB-007, DRV-APP-001), kept in
 * Redis: hashed, single use, 5 minutes, 5 guesses, 30 s between sends, and
 * hourly caps per mobile and per IP.
 */
@Injectable()
export class OtpService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly sms: SmsService,
  ) {}

  /**
   * Starts a code for `mobile` (E.164). With `send: false` the limits apply
   * and nothing is sent: used for accounts that may not sign in by OTP, so
   * the response doesn't reveal them.
   */
  async request(
    mobile: string,
    ip: string | undefined,
    { send }: { send: boolean },
  ): Promise<void> {
    const cooldown = this.key('cooldown', mobile);
    const fresh = await this.redis.set(
      cooldown,
      '1',
      'EX',
      OTP_RESEND_SECONDS,
      'NX',
    );
    if (fresh !== 'OK') {
      throw new OtpRateLimitError(Math.max(await this.redis.ttl(cooldown), 1));
    }
    await this.countOrThrow(
      this.key('hour:mobile', mobile),
      OTP_MAX_PER_MOBILE_PER_HOUR,
    );
    if (ip)
      await this.countOrThrow(this.key('hour:ip', ip), OTP_MAX_PER_IP_PER_HOUR);
    if (!send) return;

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const salt = randomBytes(16).toString('hex');
    const stored: StoredOtp = { salt, hash: hashCode(salt, code) };
    await this.redis.set(
      this.key('code', mobile),
      JSON.stringify(stored),
      'EX',
      OTP_TTL_SECONDS,
    );
    await this.redis.del(this.key('attempts', mobile));

    try {
      await this.sms.sendOtp(mobile, code);
    } catch (error) {
      // Nothing was delivered: let the user ask again straight away.
      await this.redis.del(this.key('code', mobile), cooldown);
      throw error;
    }
  }

  /** Checks a code. A correct code works once; 5 wrong guesses discard it. */
  async verify(mobile: string, code: string): Promise<OtpCheck> {
    const codeKey = this.key('code', mobile);
    const raw = await this.redis.get(codeKey);
    if (!raw) return { ok: false, reason: 'expired' };

    const attemptsKey = this.key('attempts', mobile);
    const attempts = await this.redis.incr(attemptsKey);
    if (attempts === 1) await this.redis.expire(attemptsKey, OTP_TTL_SECONDS);
    if (attempts > OTP_MAX_ATTEMPTS) {
      await this.redis.del(codeKey);
      return { ok: false, reason: 'too_many_attempts' };
    }

    const stored = JSON.parse(raw) as StoredOtp;
    const expected = Buffer.from(stored.hash, 'hex');
    const actual = Buffer.from(hashCode(stored.salt, code.trim()), 'hex');
    if (!timingSafeEqual(expected, actual)) {
      return { ok: false, reason: 'wrong_code' };
    }
    // Claim it: of two concurrent correct guesses only one deletes the key.
    if ((await this.redis.del(codeKey)) !== 1) {
      return { ok: false, reason: 'expired' };
    }
    await this.redis.del(attemptsKey);
    return { ok: true };
  }

  private async countOrThrow(key: string, max: number) {
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 60 * 60);
    if (count > max) {
      throw new OtpRateLimitError(Math.max(await this.redis.ttl(key), 1));
    }
  }

  private key(kind: string, id: string) {
    return `auth:otp:${kind}:${id}`;
  }
}
