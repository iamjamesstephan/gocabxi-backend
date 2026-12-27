import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    env: {
      JWT_SECRET: 'e2e-test-secret-that-is-at-least-32-bytes-long',
      // Many requests from one IP; test/rate-limit.e2e-spec.ts turns it on.
      RATE_LIMIT_ENABLED: 'false',
    },
    testTimeout: 30_000,
    // Each file starts the app on its own in-process PostgreSQL; under load
    // (all files in parallel) setup can take well over the default.
    hookTimeout: 90_000,
  },
});
