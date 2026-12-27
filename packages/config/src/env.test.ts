import { describe, expect, it } from 'vitest';
import {
  EnvValidationError,
  PRODUCTION_WEB_ORIGIN,
  loadApiEnv,
  loadMcpEnv,
  loadWebEnv,
} from './env.js';

const base = {
  DATABASE_URL: 'postgresql://twiggy:twiggy_local_dev@localhost:5432/twiggy_genie?schema=public',
  AUTH_SECRET: 'a'.repeat(32),
} satisfies NodeJS.ProcessEnv;

describe('environment validation', () => {
  it('applies defaults while preserving supplied API values', () => {
    const env = loadApiEnv({ ...base, NODE_ENV: 'test', LOG_LEVEL: 'warn' });

    expect(env).toMatchObject({
      NODE_ENV: 'test',
      LOG_LEVEL: 'warn',
      API_PORT: 4000,
      API_HOST: '0.0.0.0',
      WEB_ORIGIN: 'http://localhost:3000',
      MCP_URL: 'http://localhost:4001/mcp',
      EVAL_MODE: false,
    });
  });

  it('uses and canonicalizes the exact deployed web origin in production', () => {
    const apiEnv = loadApiEnv({ ...base, NODE_ENV: 'production' });
    const mcpEnv = loadMcpEnv({ ...base, NODE_ENV: 'production' });
    const webEnv = loadWebEnv({ NODE_ENV: 'production' });
    const configuredWebEnv = loadWebEnv({
      NODE_ENV: 'production',
      WEB_ORIGIN: `${PRODUCTION_WEB_ORIGIN}/`,
    });

    expect(apiEnv.WEB_ORIGIN).toBe(PRODUCTION_WEB_ORIGIN);
    expect(mcpEnv.WEB_ORIGIN).toBe(PRODUCTION_WEB_ORIGIN);
    expect(webEnv.WEB_ORIGIN).toBe(PRODUCTION_WEB_ORIGIN);
    expect(configuredWebEnv.WEB_ORIGIN).toBe(PRODUCTION_WEB_ORIGIN);
  });

  it('rejects WEB_ORIGIN values that are URLs rather than origins', () => {
    expect(() =>
      loadWebEnv({ NODE_ENV: 'production', WEB_ORIGIN: `${PRODUCTION_WEB_ORIGIN}/login` }),
    ).toThrow(/origin without a path/);
  });

  it('coerces API_PORT and EVAL_MODE from strings', () => {
    const env = loadApiEnv({
      ...base,
      API_PORT: '4123',
      EVAL_MODE: 'true',
      EVAL_SECRET: 'b'.repeat(32),
    });

    expect(env.API_PORT).toBe(4123);
    expect(env.EVAL_MODE).toBe(true);
  });

  it('rejects non-PostgreSQL database URLs', () => {
    expect(() => loadApiEnv({ ...base, DATABASE_URL: 'mysql://localhost:3306/db' })).toThrow(
      EnvValidationError,
    );
  });

  it('requires EVAL_SECRET when EVAL_MODE is enabled', () => {
    expect(() => loadApiEnv({ ...base, EVAL_MODE: 'true' })).toThrow(/EVAL_SECRET/);
  });

  it('accepts a short-circuiting empty EVAL_SECRET when EVAL_MODE is off', () => {
    const env = loadApiEnv({ ...base, EVAL_MODE: 'false', EVAL_SECRET: '' });
    expect(env.EVAL_SECRET).toBeUndefined();
  });

  it('validates MCP and web service environments', () => {
    const mcpEnv = loadMcpEnv(base);
    expect(mcpEnv).toMatchObject({
      MCP_PORT: 4001,
      MCP_HOST: '0.0.0.0',
      MCP_SERVER_NAME: 'twiggy-genie',
    });

    const webEnv = loadWebEnv({});
    expect(webEnv).toMatchObject({
      PORT: 3000,
      API_URL: 'http://localhost:4000',
      NEXT_PUBLIC_APP_NAME: 'Twiggy Genie',
      TWIGGY_OPENCODE_LOCAL: false,
    });
    expect(loadWebEnv({ PORT: '3188' }).PORT).toBe(3188);
    expect(() => loadWebEnv({ PORT: '70000' })).toThrow(EnvValidationError);
    expect(webEnv.LLM_PROVIDER).toBeUndefined();
    expect(loadWebEnv({ TWIGGY_OPENCODE_LOCAL: 'true' }).TWIGGY_OPENCODE_LOCAL).toBe(true);
    expect(() => loadWebEnv({ NODE_ENV: 'production', TWIGGY_OPENCODE_LOCAL: 'true' })).toThrow(
      /TWIGGY_OPENCODE_LOCAL/,
    );
    expect(
      loadWebEnv({
        LLM_PROVIDER: 'openai-compatible',
        LLM_MODEL: 'test-model',
        LLM_API_KEY: 'test-key',
        LLM_BASE_URL: 'https://llm.example.test/v1',
      }),
    ).toMatchObject({
      LLM_PROVIDER: 'openai-compatible',
      LLM_MODEL: 'test-model',
      LLM_BASE_URL: 'https://llm.example.test/v1',
    });
  });
});
