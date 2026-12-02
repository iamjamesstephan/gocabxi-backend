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

export async function createTestApp(sms: FakeSms = new FakeSms()): Promise<{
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
    .overrideProvider(SmsService)
    .useValue(sms)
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
