import { Injectable, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import { clientInfo } from '../auth/client-info.js';
import { REDIS } from '../redis/redis.module.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

/** Requests per minute per client IP, for each endpoint (unless it sets its own). */
export const DEFAULT_PER_MINUTE = 300;

/** Counts per client IP as seen through Cloudflare (CF-Connecting-IP). */
@Injectable()
export class ApiThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(
    req: Record<string, any>,
  ): Promise<string> {
    return clientInfo(req as Request).ip ?? 'unknown';
  }
}

/**
 * Rate limits (SRS SEC-008). Every endpoint allows DEFAULT_PER_MINUTE requests a
 * minute per IP; sign-in, booking and payment endpoints set lower limits with
 * `@Throttle`. RATE_LIMIT_ENABLED=false turns them off (tests only; refused in
 * production).
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        throttlers: [
          { name: 'default', ttl: 60_000, limit: DEFAULT_PER_MINUTE },
        ],
        storage: new RedisThrottlerStorage(redis),
        errorMessage: 'Too many requests. Try again shortly.',
        skipIf: () => process.env.RATE_LIMIT_ENABLED === 'false',
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: ApiThrottlerGuard }],
})
export class RateLimitModule {}
