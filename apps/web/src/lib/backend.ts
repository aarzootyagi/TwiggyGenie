import { loadWebEnv } from '@twiggy/config';

const webEnv = loadWebEnv();
const apiBaseUrl = webEnv.API_URL;
const webOrigin = webEnv.WEB_ORIGIN;

export function trustedBrowserOrigin(request: Request): boolean {
  return request.headers.get('origin') === webOrigin;
}

export async function apiRequest(
  request: Request,
  route: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  const cookie = request.headers.get('cookie');
  if (cookie !== null) headers.set('cookie', cookie);
  if (init.method !== undefined && !['GET', 'HEAD'].includes(init.method.toUpperCase())) {
    headers.set('origin', webOrigin);
  }
  return fetch(new URL(route.replace(/^\/+/, ''), `${apiBaseUrl}/`), {
    ...init,
    headers,
    cache: 'no-store',
  });
}

export async function jsonOrError(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {
      error: { code: 'UPSTREAM_ERROR', message: 'The service returned an invalid response.' },
    };
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}
