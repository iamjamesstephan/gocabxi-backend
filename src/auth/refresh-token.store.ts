import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import {
  refreshTokens,
  revokedRefreshTokenFamilies,
} from '../database/schema.js';

/**
 * PostgreSQL storage for refresh tokens. Kept as a plain class so tests can
 * run the package's store contract against it; `RefreshTokenStoreProvider`
 * registers it with the module.
 */
export class DrizzleRefreshTokenStore implements RefreshTokenStore {
  constructor(private readonly db: PgAsyncDatabase<any, any>) {}

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const [row] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.id, id));
    if (!row) return undefined;
    return {
      id: row.id,
      familyId: row.familyId,
      userId: row.userId,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      familyExpiresAt: row.familyExpiresAt,
      // Optional fields come back absent, never null.
      ...(row.usedAt ? { usedAt: row.usedAt } : {}),
      ...(row.claims ? { claims: row.claims as Record<string, unknown> } : {}),
    };
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.db.insert(refreshTokens).values({
      id: record.id,
      familyId: record.familyId,
      userId: record.userId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      familyExpiresAt: record.familyExpiresAt,
      usedAt: record.usedAt ?? null,
      claims: record.claims ?? null,
    });
    // Keep the tables bounded, using TokenService's clock.
    await this.db
      .delete(refreshTokens)
      .where(lt(refreshTokens.familyExpiresAt, record.createdAt));
    await this.db
      .delete(revokedRefreshTokenFamilies)
      .where(lt(revokedRefreshTokenFamilies.expiresAt, record.createdAt));
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    // One conditional write: of concurrent calls exactly one updates the row.
    const rows = await this.db
      .update(refreshTokens)
      .set({ usedAt: at })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt)))
      .returning({ id: refreshTokens.id });
    return rows.length === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.db.execute(sql`
      insert into ${revokedRefreshTokenFamilies} (family_id, expires_at)
      select ${familyId},
             coalesce(max(${refreshTokens.familyExpiresAt}), now() + interval '365 days')
        from ${refreshTokens}
       where ${refreshTokens.familyId} = ${familyId}
      on conflict (family_id) do nothing`);
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ familyId: revokedRefreshTokenFamilies.familyId })
      .from(revokedRefreshTokenFamilies)
      .where(eq(revokedRefreshTokenFamilies.familyId, familyId));
    return row !== undefined;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.db.execute(sql`
      insert into ${revokedRefreshTokenFamilies} (family_id, expires_at)
      select ${refreshTokens.familyId}, max(${refreshTokens.familyExpiresAt})
        from ${refreshTokens}
       where ${refreshTokens.userId} = ${userId}
       group by ${refreshTokens.familyId}
      on conflict (family_id) do nothing`);
  }
}

/** Registers the PostgreSQL store with @nestjs/authentication. */
@Injectable()
export class RefreshTokenStoreProvider extends DrizzleRefreshTokenStore {
  constructor(
    @InjectDrizzle() db: PgAsyncDatabase<any, any>,
    storage: AuthenticationStorage,
  ) {
    super(db);
    storage.registerSource({ refreshTokens: this });
  }
}
