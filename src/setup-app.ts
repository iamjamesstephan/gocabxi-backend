import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import helmet from 'helmet';
import { ApiExceptionFilter } from './common/api-exception.filter.js';

export function setupApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  // Standard security headers (HSTS, nosniff, frame and referrer rules) and no
  // X-Powered-By. The API returns JSON, so the page-oriented Content Security
  // Policy is left to the few HTML pages (Swagger, invoices, test checkout).
  app.use(
    helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }),
  );
  // Browsers hide response headers unless listed: Retry-After tells the apps
  // how long to wait after a 429 (OTP, sign-in, quotes).
  app.enableCors({ exposedHeaders: ['Retry-After'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  // Adds a stable `code` to every error response.
  app.useGlobalFilters(new ApiExceptionFilter());
}
