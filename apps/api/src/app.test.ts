import { loadApiEnv } from '@twiggy/config';
import { describe, expect, it } from 'vitest';
import { buildApiApp } from './app.js';

describe('API foundation routes', () => {
  it('reports liveness without requiring a commerce feature', async () => {
    const env = loadApiEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://twiggy:twiggy_local_dev@localhost:5432/twiggy_genie_test',
      AUTH_SECRET: 'a'.repeat(32),
    });
    const app = await buildApiApp({ env });

    try {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: 'ok',
        service: 'api',
        version: '0.1.0',
      });
    } finally {
      await app.close();
    }
  });
});
