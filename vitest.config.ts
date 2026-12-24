import path from 'node:path';
import { defineConfig } from 'vitest/config';

const rootDir = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      '@twiggy/config': path.resolve(rootDir, 'packages/config/src/index.ts'),
      '@twiggy/domain': path.resolve(rootDir, 'packages/domain/src/index.ts'),
      '@twiggy/db': path.resolve(rootDir, 'packages/db/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**'],
    testTimeout: 15_000,
    // Integration suites share one PostgreSQL test database and reset tables
    // between tests, so test files must not run concurrently.
    fileParallelism: false,
  },
});
