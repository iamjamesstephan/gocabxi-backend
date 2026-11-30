import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AuthUsersService } from '../auth/auth-users.service.js';
import { REDIS } from '../redis/redis.module.js';

const TTL_SECONDS = 5 * 60;
const VERSION_KEY = 'access:permissions:version';

/**
 * A user's permission keys, cached in Redis for 5 minutes.
 *
 * Call `invalidateUser()` after changing a user's roles and `invalidateAll()`
 * after changing a role's permissions: the next check reads the database.
 * The TTL bounds staleness for changes made outside the app. If Redis is down,
 * every check reads the database.
 */
@Injectable()
export class UserPermissionsService {
  private readonly logger = new Logger(UserPermissionsService.name);

  constructor(
    private readonly authUsers: AuthUsersService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async keysFor(userId: string): Promise<string[]> {
    const key = await this.cacheKey(userId);
    if (key) {
      try {
        const cached = await this.redis.get(key);
        if (cached) return JSON.parse(cached) as string[];
      } catch (error) {
        this.warn(error);
      }
    }
    const keys = await this.authUsers.permissionKeys(userId);
    if (key) {
      await this.redis
        .set(key, JSON.stringify(keys), 'EX', TTL_SECONDS)
        .catch((error: unknown) => this.warn(error));
    }
    return keys;
  }

  async has(userId: string, permission: string): Promise<boolean> {
    return (await this.keysFor(userId)).includes(permission);
  }

  async invalidateUser(userId: string): Promise<void> {
    const key = await this.cacheKey(userId);
    if (key) await this.redis.del(key).catch((e: unknown) => this.warn(e));
  }

  /** Every cached entry becomes stale at once (a new version number). */
  async invalidateAll(): Promise<void> {
    await this.redis.incr(VERSION_KEY).catch((e: unknown) => this.warn(e));
  }

  private async cacheKey(userId: string): Promise<string | null> {
    try {
      const version = (await this.redis.get(VERSION_KEY)) ?? '0';
      return `access:permissions:${version}:${userId}`;
    } catch (error) {
      this.warn(error);
      return null;
    }
  }

  private warn(error: unknown) {
    this.logger.warn(
      `Permission cache unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
