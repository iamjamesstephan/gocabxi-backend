// The real AppModule over in-process PostgreSQL (PGlite) and a fake Redis.
import { PasswordHasher } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { getDrizzleToken } from '@nestjs/drizzle';
import { Test } from '@nestjs/testing';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { seedReferenceData } from '../src/database/migrate.js';
import { REDIS } from '../src/redis/redis.module.js';
import { setupApp } from '../src/setup-app.js';
import { FakeRedis } from './fake-redis.js';
import { createTestDb } from './pg-test-db.js';

export const fastHasher = new PasswordHasher({ logN: 10 });

export async function createTestApp(): Promise<{
  app: INestApplication<App>;
  db: PgliteDatabase;
  close: () => Promise<void>;
}> {
  const { db, close: closeDb } = await createTestDb();
  await seedReferenceData(db);

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(getDrizzleToken())
    .useValue(db)
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .overrideProvider(PasswordHasher)
    .useValue(fastHasher)
    .compile();

  const app = moduleRef.createNestApplication<INestApplication<App>>();
  setupApp(app);
  await app.init();
  return {
    app,
    db,
    close: async () => {
      await app.close();
      await closeDb();
    },
  };
}
