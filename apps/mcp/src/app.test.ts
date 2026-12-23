import { loadMcpEnv } from '@twiggy/config';
import { describe, expect, it } from 'vitest';
import { buildMcpApp } from './app.js';

describe('MCP foundation routes', () => {
  it('reports liveness without exposing commerce tools', async () => {
    const env = loadMcpEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://twiggy:twiggy_local_dev@localhost:5432/twiggy_genie_test',
    });
    const app = await buildMcpApp({ env });

    try {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: 'ok',
        service: 'mcp',
        version: '0.1.0',
      });

      const disallowed = await app.inject({ method: 'GET', url: '/mcp' });
      expect(disallowed.statusCode).toBe(405);
      expect(disallowed.headers.allow).toBe('POST');
    } finally {
      await app.close();
    }
  });
});
