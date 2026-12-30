// The real AppModule over in-process PostgreSQL (PGlite) and a fake Redis.
import { PasswordHasher } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { getDrizzleToken } from '@nestjs/drizzle';
import { InMemoryDisk, STORAGE_MODULE_OPTIONS } from '@nestjs/storage';
import { Test } from '@nestjs/testing';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { seedReferenceData } from '../src/database/migrate.js';
import { REDIS } from '../src/redis/redis.module.js';
import { setupApp } from '../src/setup-app.js';
import { SmsService } from '../src/sms/sms.service.js';
import { FakeRedis } from './fake-redis.js';
import { createTestDb } from './pg-test-db.js';

export const fastHasher = new PasswordHasher({ logN: 10 });

/** Records OTPs instead of sending them. */
export class FakeSms {
  sent: { mobile: string; code: string }[] = [];
  fail = false;
  async sendOtp(mobile: string, code: string) {
    if (this.fail) throw new Error('gateway down');
    this.sent.push({ mobile, code });
  }
  lastCodeFor(mobile: string) {
    return this.sent.filter((s) => s.mobile === mobile).at(-1)?.code;
  }
}

/**
 * Files go to memory in tests, never to the R2 bucket in `.env`. Signed links
 * point at a fake host.
 */
export function memoryStorage(
  disk = new InMemoryDisk({
    signedUrls: { baseUrl: 'https://files.test/f', keys: ['k'.repeat(32)] },
  }),
) {
  return { disk, options: { default: 'files', disks: { files: disk } } };
}

/** Extra providers to replace, e.g. `[[DistanceService, fake]]`. */
export type Overrides = [token: unknown, value: unknown][];

export async function createTestApp(
  sms: FakeSms = new FakeSms(),
  overrides: Overrides = [],
): Promise<{
  app: INestApplication<App>;
  db: PgliteDatabase;
  close: () => Promise<void>;
}> {
  const { db, close: closeDb } = await createTestDb();
  await seedReferenceData(db);

  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(getDrizzleToken())
    .useValue(db)
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .overrideProvider(PasswordHasher)
    .useValue(fastHasher)
    .overrideProvider(SmsService)
    .useValue(sms);
  if (!overrides.some(([token]) => token === STORAGE_MODULE_OPTIONS))
    builder = builder
      .overrideProvider(STORAGE_MODULE_OPTIONS)
      .useValue(memoryStorage().options);
  for (const [token, value] of overrides) {
    builder = builder.overrideProvider(token as any).useValue(value);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<INestApplication<App>>({
    rawBody: true,
  });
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
