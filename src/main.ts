import { PasswordHasher } from '@nestjs/authentication';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { getDrizzleToken } from '@nestjs/drizzle';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import type { Database } from './database/database.module.js';
import { migrateAndSeed } from './database/migrate.js';
import { testCheckoutHandler } from './dev/test-checkout.js';
import { setupApp } from './setup-app.js';
import { bootstrapSuperAdmin } from './users/bootstrap-super-admin.js';

async function bootstrap() {
  // rawBody: the Razorpay webhook signature is computed over the exact bytes.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableShutdownHooks();
  setupApp(app);

  const config = app.get(ConfigService);
  if (config.get<string>('DB_MIGRATE_ON_START', 'true') !== 'false') {
    // Fail fast: an app on an out-of-date schema must not serve traffic.
    const db = app.get<Database>(getDrizzleToken());
    await migrateAndSeed(db);

    // Not fatal: a mistake in SUPER_ADMIN_* must not take the API down.
    // The error is logged; fix the variables and redeploy.
    await bootstrapSuperAdmin(
      db,
      {
        name: config.get<string>('SUPER_ADMIN_NAME'),
        mobile: config.get<string>('SUPER_ADMIN_MOBILE'),
        email: config.get<string>('SUPER_ADMIN_EMAIL'),
        password: config.get<string>('SUPER_ADMIN_PASSWORD'),
      },
      new PasswordHasher(),
    ).catch((error: unknown) =>
      new Logger('SuperAdmin').error(
        error instanceof Error ? error.message : String(error),
      ),
    );
  }

  const swaggerConfig = new DocumentBuilder()
    .setTitle('GoCabxi API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  // The docs page embeds the API description in swagger-ui-init.js, which
  // Cloudflare would otherwise cache (it caches .js files) and keep serving
  // the previous version after a deploy.
  app.use(
    ['/api/docs', '/api/docs-json'],
    (
      _req: unknown,
      res: { setHeader(n: string, v: string): void },
      next: () => void,
    ) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    },
  );
  SwaggerModule.setup('api/docs', app, document);

  if (config.get<string>('TEST_CHECKOUT_ENABLED') === 'true') {
    app.use('/test-checkout', testCheckoutHandler());
    new Logger('TestCheckout').warn(
      'Test checkout page is ON at /test-checkout. Turn off TEST_CHECKOUT_ENABLED when done.',
    );
  }

  const port = config.get<number>('PORT', 3000);
  await app.listen(port);
}
await bootstrap();
