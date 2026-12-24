import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { defineConfig, devices } from '@playwright/test';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../.env'), quiet: true });

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error('Set TEST_DATABASE_URL to the dedicated test database.');
const databaseUrl = new URL(testDatabaseUrl);
if (
  !['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname) ||
  databaseUrl.pathname !== '/twiggy_genie_test'
) {
  throw new Error('Browser E2E requires the local twiggy_genie_test database, never DATABASE_URL.');
}

const serviceEnvironment = {
  DATABASE_URL: testDatabaseUrl,
  LOG_LEVEL: 'silent',
  NODE_ENV: 'development',
  WEB_ORIGIN: 'http://localhost:3100',
  API_URL: 'http://localhost:4102',
  MCP_URL: 'http://localhost:4103/mcp',
  AUTH_SECRET: 'local-e2e-only-auth-secret-with-32-bytes',
};

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: process.env.CI ? 2 : 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:3100',
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: [
    {
      command: 'npm run dev -w @twiggy/api',
      url: 'http://localhost:4102/health',
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...serviceEnvironment,
        NODE_ENV: 'test',
        API_PORT: '4102',
        API_HOST: '127.0.0.1',
      },
    },
    {
      command: 'npm run dev -w @twiggy/mcp',
      url: 'http://localhost:4103/health',
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...serviceEnvironment,
        MCP_PORT: '4103',
        MCP_HOST: '127.0.0.1',
        MCP_ALLOWED_HOSTS: 'localhost,127.0.0.1',
        MCP_ALLOWED_ORIGINS: 'http://localhost:3100',
      },
    },
    {
      command: 'npm run dev -w @twiggy/web -- --hostname 127.0.0.1 --port 3100',
      url: 'http://localhost:3100',
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...serviceEnvironment,
        API_URL: 'http://localhost:4102',
        MCP_URL: 'http://localhost:4103/mcp',
        TWIGGY_E2E_MODE: 'true',
      },
    },
  ],
});
