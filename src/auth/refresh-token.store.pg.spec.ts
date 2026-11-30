// Runs @nestjs/authentication's own store contract against the PostgreSQL store.
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { createTestDb } from '../../test/pg-test-db.js';
import { DrizzleRefreshTokenStore } from './refresh-token.store.js';

describe('DrizzleRefreshTokenStore contract', () => {
  let db: PgliteDatabase;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
  });

  afterAll(async () => {
    await close();
  });

  const cases = authenticationStoreContract(
    () => ({ refreshTokens: new DrizzleRefreshTokenStore(db) }),
    { contracts: ['refreshTokens'], concurrent: true },
  );

  it.each(cases.map((c) => [c.name, c]))('%s', async (_name, c) => {
    await c.run();
  });
});
