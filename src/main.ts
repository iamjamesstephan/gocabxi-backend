import { PasswordHasher } from '@nestjs/authentication';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { getDrizzleToken } from '@nestjs/drizzle';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import type { Database } from './database/database.module.js';
import { migrateAndSeed } from './database/migrate.js';
import { setupApp } from './setup-app.js';
import { bootstrapSuperAdmin } from './users/bootstrap-super-admin.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  setupApp(app);

  const config = app.get(ConfigService);
  if (config.get<string>('DB_MIGRATE_ON_START', 'true') !== 'false') {
    // Fail fast: an app on an out-of-date schema must not serve traffic.
    const db = app.get<Database>(getDrizzleToken());
    await migrateAndSeed(db);
    await bootstrapSuperAdmin(
      db,
      {
        name: config.get<string>('SUPER_ADMIN_NAME'),
        mobile: config.get<string>('SUPER_ADMIN_MOBILE'),
        email: config.get<string>('SUPER_ADMIN_EMAIL'),
        password: config.get<string>('SUPER_ADMIN_PASSWORD'),
      },
      new PasswordHasher(),
    );
  }

  const swaggerConfig = new DocumentBuilder()
    .setTitle('GoCabxi API')
    .setVersion('1.0')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  const port = config.get<number>('PORT', 3000);
  await app.listen(port);
}
await bootstrap();
