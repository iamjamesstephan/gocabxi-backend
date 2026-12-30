import { Logger } from '@nestjs/common';

type Env = Record<string, unknown>;

const MIN_JWT_SECRET_BYTES = 32;
const BOOLEANS = [
  'DB_SSL',
  'DB_MIGRATE_ON_START',
  'TEST_CHECKOUT_ENABLED',
  'DISPATCH_SWEEP_ENABLED',
  'SUPPORT_SWEEP_ENABLED',
  'TRACKING_SWEEP_ENABLED',
  'RATE_LIMIT_ENABLED',
];
const PORTS = ['PORT', 'PGPORT', 'REDIS_PORT'];

/**
 * Checks the environment when the app starts, so a missing or mistyped
 * variable stops the deploy with a clear message instead of failing later
 * (for example in the middle of a payment). Values are never printed.
 *
 * Always checked: number and true/false formats, settings that only work in
 * pairs. With APP_ENV=production also: JWT_SECRET, the database and Redis,
 * and no test-only switches. (APP_ENV, not NODE_ENV: NODE_ENV=production makes
 * `npm install` skip the devDependencies the Cloudways build needs.)
 */
export function validateEnv(env: Env): Env {
  const problems: string[] = [];
  const str = (k: string) => {
    const v = env[k];
    return typeof v === 'string' ? v.trim() : v === undefined ? '' : String(v);
  };
  const has = (k: string) => str(k) !== '';
  const production = str('APP_ENV') === 'production';

  for (const k of PORTS) {
    if (has(k) && !/^\d+$/.test(str(k)))
      problems.push(`${k} must be a port number`);
  }
  if (has('DB_POOL_MAX') && !/^[1-9]\d*$/.test(str('DB_POOL_MAX'))) {
    problems.push('DB_POOL_MAX must be a whole number above 0');
  }
  for (const k of BOOLEANS) {
    if (has(k) && !['true', 'false'].includes(str(k)))
      problems.push(`${k} must be true or false`);
  }

  // Settings that only work together.
  if (has('RAZORPAY_KEY_ID') !== has('RAZORPAY_KEY_SECRET')) {
    problems.push(
      'Set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, or neither',
    );
  }
  if (
    has('RAZORPAY_KEY_ID') &&
    !/^rzp_(test|live)_/.test(str('RAZORPAY_KEY_ID'))
  ) {
    problems.push('RAZORPAY_KEY_ID must start with rzp_test_ or rzp_live_');
  }
  if (
    str('TEST_CHECKOUT_ENABLED') === 'true' &&
    str('RAZORPAY_KEY_ID').startsWith('rzp_live_')
  ) {
    problems.push('TEST_CHECKOUT_ENABLED cannot be on with live Razorpay keys');
  }
  const R2 = [
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET',
  ];
  if (R2.some(has) && !R2.every(has)) {
    problems.push(`Set all of ${R2.join(', ')}, or none`);
  }
  if (has('R2_ACCOUNT_ID') && !/^[0-9a-f]{32}$/.test(str('R2_ACCOUNT_ID'))) {
    problems.push(
      'R2_ACCOUNT_ID must be the 32-character account ID from the R2 endpoint',
    );
  }
  if (has('SMS_API_KEY') && str('SMS_PROVIDER') !== 'log') {
    for (const k of ['SMS_SENDER_ID', 'SMS_ENTITY_ID', 'SMS_OTP_TEMPLATE_ID']) {
      if (!has(k)) problems.push(`${k} is required with SMS_API_KEY`);
    }
  }
  if (
    has('JWT_SECRET') &&
    Buffer.byteLength(str('JWT_SECRET'), 'utf8') < MIN_JWT_SECRET_BYTES
  ) {
    problems.push(`JWT_SECRET must be at least ${MIN_JWT_SECRET_BYTES} bytes`);
  }

  if (production) {
    if (!has('JWT_SECRET')) problems.push('JWT_SECRET is required');
    if (!has('DATABASE_URL')) {
      for (const k of ['PGHOST', 'PGDATABASE', 'PGUSER', 'PGPASSWORD']) {
        if (!has(k)) problems.push(`${k} is required (or set DATABASE_URL)`);
      }
    }
    if (!has('REDIS_HOST')) problems.push('REDIS_HOST is required');
    if (str('SMS_PROVIDER') === 'log') {
      problems.push(
        'SMS_PROVIDER=log writes OTPs to the log; not allowed in production',
      );
    } else if (!has('SMS_API_KEY')) {
      problems.push('SMS_API_KEY is required for OTP sign-in');
    }
    if (str('RATE_LIMIT_ENABLED') === 'false') {
      problems.push('RATE_LIMIT_ENABLED=false is not allowed in production');
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `Environment settings need fixing:\n  - ${problems.join('\n  - ')}\n` +
        'Set them in the server environment (Cloudways) or .env, then restart.',
    );
  }

  const logger = new Logger('Config');
  if (production && str('TEST_CHECKOUT_ENABLED') === 'true') {
    logger.warn(
      'TEST_CHECKOUT_ENABLED is on in production. Turn it off when done testing.',
    );
  }
  if (production && !has('TURNSTILE_SECRET_KEY')) {
    logger.warn(
      'TURNSTILE_SECRET_KEY is not set: website forms rely on rate limits and the honeypot only.',
    );
  }
  if (production && !has('R2_ACCOUNT_ID')) {
    logger.warn('R2 is not set: photo and document uploads are unavailable.');
  }
  if (production && !has('RAZORPAY_KEY_ID')) {
    logger.warn('RAZORPAY_KEY_ID is not set: online payment is unavailable.');
  }
  return env;
}
