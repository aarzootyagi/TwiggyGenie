import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTION_WEB_ORIGIN } from '@twiggy/config';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function loadBackendForOrigin(webOrigin: string) {
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('WEB_ORIGIN', webOrigin);
  vi.stubEnv('API_URL', 'http://api.internal');
  expect(process.env.WEB_ORIGIN).toBe(webOrigin);
  return import('./backend.js');
}

describe('browser and API origin forwarding', () => {
  it('accepts only the configured deployed browser origin', async () => {
    const { trustedBrowserOrigin } = await loadBackendForOrigin(PRODUCTION_WEB_ORIGIN);

    expect(
      trustedBrowserOrigin(
        new Request(`${PRODUCTION_WEB_ORIGIN}/api/backend/api/auth/signup`, {
          method: 'POST',
          headers: { origin: PRODUCTION_WEB_ORIGIN },
        }),
      ),
    ).toBe(true);
    expect(
      trustedBrowserOrigin(
        new Request(`${PRODUCTION_WEB_ORIGIN}/api/backend/api/auth/signup`, {
          method: 'POST',
          headers: { origin: 'https://attacker.example' },
        }),
      ),
    ).toBe(false);
    expect(
      trustedBrowserOrigin(
        new Request(`${PRODUCTION_WEB_ORIGIN}/api/backend/api/auth/signup`, {
          method: 'POST',
        }),
      ),
    ).toBe(false);
  });

  it('forwards the canonical configured origin to the private API', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://api.internal/api/auth/signup');
      expect(new Headers(init?.headers).get('origin')).toBe(PRODUCTION_WEB_ORIGIN);
      return new Response('ok');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { apiRequest } = await loadBackendForOrigin(PRODUCTION_WEB_ORIGIN);

    await apiRequest(
      new Request(`${PRODUCTION_WEB_ORIGIN}/api/backend/api/auth/signup`, { method: 'POST' }),
      '/api/auth/signup',
      { method: 'POST', body: '{}' },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
