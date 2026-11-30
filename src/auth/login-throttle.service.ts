import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module.js';

const WINDOW_SECONDS = 15 * 60;
/** Failed sign-ins allowed per account, and per client IP, in the window. */
export const MAX_FAILURES_PER_ACCOUNT = 5;
export const MAX_FAILURES_PER_IP = 20;

/**
 * Counts failed sign-ins in Redis (SRS SEC-008). If Redis is unreachable,
 * sign-in is allowed rather than blocked for everyone; a warning is logged.
 */
@Injectable()
export class LoginThrottleService {
  private readonly logger = new Logger(LoginThrottleService.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Seconds until another attempt is allowed, or 0 if allowed now. */
  async retryAfter(identifier: string, ip?: string): Promise<number> {
    try {
      const checks: [string, number][] = [
        [this.accountKey(identifier), MAX_FAILURES_PER_ACCOUNT],
      ];
      if (ip) checks.push([this.ipKey(ip), MAX_FAILURES_PER_IP]);
      let wait = 0;
      for (const [key, max] of checks) {
        const count = Number(await this.redis.get(key));
        if (count >= max) {
          wait = Math.max(wait, Math.max(await this.redis.ttl(key), 1));
        }
      }
      return wait;
    } catch (error) {
      this.warn(error);
      return 0;
    }
  }

  async recordFailure(identifier: string, ip?: string): Promise<void> {
    try {
      for (const key of [
        this.accountKey(identifier),
        ...(ip ? [this.ipKey(ip)] : []),
      ]) {
        const count = await this.redis.incr(key);
        if (count === 1) await this.redis.expire(key, WINDOW_SECONDS);
      }
    } catch (error) {
      this.warn(error);
    }
  }

  /** A successful sign-in clears the account's count (not the IP's). */
  async reset(identifier: string): Promise<void> {
    try {
      await this.redis.del(this.accountKey(identifier));
    } catch (error) {
      this.warn(error);
    }
  }

  private accountKey(identifier: string) {
    return `auth:login-fail:account:${identifier.trim().toLowerCase()}`;
  }

  private ipKey(ip: string) {
    return `auth:login-fail:ip:${ip}`;
  }

  private warn(error: unknown) {
    this.logger.warn(
      `Sign-in throttling unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
