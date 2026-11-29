import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.spec.ts'],
    // In-process PostgreSQL (PGlite) suites run in parallel and compete for
    // CPU; the default 5 s is too tight for the first test in a busy file.
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
