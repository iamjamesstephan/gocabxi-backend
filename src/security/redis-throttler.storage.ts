import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module.js';

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/**
 * Rate-limit counters in Redis, so every app instance shares them and a
 * restart does not reset them. If Redis is unreachable the request is let
 * through (a warning is logged): the API stays up.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger('RateLimit');

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async increment(
    key: string,
    ttlMs: number,
    limit: number,
    _blockDuration: number,
    name: string,
  ): Promise<ThrottlerStorageRecord> {
    const k = `ratelimit:${name}:${key}`;
    const windowSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    try {
      const hits = await this.redis.incr(k);
      if (hits === 1) await this.redis.expire(k, windowSeconds);
      let left = await this.redis.ttl(k);
      if (left < 0) {
        await this.redis.expire(k, windowSeconds);
        left = windowSeconds;
      }
      const isBlocked = hits > limit;
      return {
        totalHits: hits,
        timeToExpire: left,
        isBlocked,
        timeToBlockExpire: isBlocked ? left : 0,
      };
    } catch (error) {
      this.logger.warn(
        `Rate limit unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        totalHits: 0,
        timeToExpire: 0,
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }
}
