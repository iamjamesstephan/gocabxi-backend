import { validateEnv } from './env.validation.js';

const SECRET = 'x'.repeat(40);
const production = {
  APP_ENV: 'production',
  JWT_SECRET: SECRET,
  DATABASE_URL: 'postgres://u:p@db/app',
  REDIS_HOST: 'redis',
  SMS_API_KEY: 'k',
  SMS_SENDER_ID: 'GOCABX',
  SMS_ENTITY_ID: '1',
  SMS_OTP_TEMPLATE_ID: '2',
};
const problemsOf = (env: Record<string, string>) => {
  try {
    validateEnv(env);
    return [];
  } catch (error) {
    return (error as Error).message
      .split('\n')
      .filter((l) => l.startsWith('  - '))
      .map((l) => l.slice(4));
  }
};

describe('validateEnv', () => {
  it('accepts a complete production environment', () => {
    expect(problemsOf(production)).toEqual([]);
  });

  it('accepts an almost empty environment outside production', () => {
    expect(problemsOf({ APP_ENV: 'development' })).toEqual([]);
  });

  it('lists what production is missing, without printing values', () => {
    const problems = problemsOf({ APP_ENV: 'production', PGHOST: 'db' });
    expect(problems).toEqual([
      'JWT_SECRET is required',
      'PGDATABASE is required (or set DATABASE_URL)',
      'PGUSER is required (or set DATABASE_URL)',
      'PGPASSWORD is required (or set DATABASE_URL)',
      'REDIS_HOST is required',
      'SMS_API_KEY is required for OTP sign-in',
    ]);
  });

  it('checks formats and pairs everywhere', () => {
    expect(
      problemsOf({
        PORT: 'abc',
        DB_SSL: 'yes',
        DB_POOL_MAX: '0',
        RAZORPAY_KEY_ID: 'key',
        JWT_SECRET: 'short',
        SMS_API_KEY: 'k',
      }),
    ).toEqual([
      'PORT must be a port number',
      'DB_POOL_MAX must be a whole number above 0',
      'DB_SSL must be true or false',
      'Set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, or neither',
      'RAZORPAY_KEY_ID must start with rzp_test_ or rzp_live_',
      'SMS_SENDER_ID is required with SMS_API_KEY',
      'SMS_ENTITY_ID is required with SMS_API_KEY',
      'SMS_OTP_TEMPLATE_ID is required with SMS_API_KEY',
      'JWT_SECRET must be at least 32 bytes',
    ]);
  });

  it('refuses test-only switches where they are dangerous', () => {
    expect(
      problemsOf({
        ...production,
        SMS_PROVIDER: 'log',
        RATE_LIMIT_ENABLED: 'false',
        RAZORPAY_KEY_ID: 'rzp_live_abc',
        RAZORPAY_KEY_SECRET: 's',
        TEST_CHECKOUT_ENABLED: 'true',
      }),
    ).toEqual([
      'TEST_CHECKOUT_ENABLED cannot be on with live Razorpay keys',
      'SMS_PROVIDER=log writes OTPs to the log; not allowed in production',
      'RATE_LIMIT_ENABLED=false is not allowed in production',
    ]);
  });

  it('never puts a value in the message', () => {
    expect(() => validateEnv({ JWT_SECRET: 'my-short-secret' })).toThrow(
      /^(?!.*my-short-secret)/s,
    );
  });
});
