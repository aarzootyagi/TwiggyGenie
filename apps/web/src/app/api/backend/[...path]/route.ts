import { apiRequest, trustedBrowserOrigin } from '@/lib/backend';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const allowedPrefixes = [
  'api/auth/signup',
  'api/auth/login',
  'api/auth/logout',
  'api/me',
  'api/cart',
  'api/orders',
  'api/restaurants',
  'api/conversations',
];
const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const route = path.join('/');
  if (!allowedPrefixes.some((prefix) => route === prefix || route.startsWith(`${prefix}/`))) {
    return Response.json(
      { error: { code: 'NOT_FOUND', message: 'Route was not found.' } },
      { status: 404 },
    );
  }
  const method = request.method.toUpperCase();
  if (!methods.includes(method as (typeof methods)[number])) {
    return Response.json(
      { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method is not allowed.' } },
      { status: 405 },
    );
  }
  if (!['GET', 'HEAD'].includes(method) && !trustedBrowserOrigin(request)) {
    return Response.json(
      { error: { code: 'FORBIDDEN', message: 'Request origin is not allowed.' } },
      { status: 403 },
    );
  }
  const rawBody = ['GET', 'HEAD'].includes(method) ? undefined : await request.arrayBuffer();
  const upstream = await apiRequest(request, `/${route}`, {
    method,
    ...(rawBody === undefined ? {} : { body: rawBody }),
    headers: request.headers.get('content-type')
      ? { 'content-type': request.headers.get('content-type')! }
      : undefined,
  });
  const body = await upstream.arrayBuffer();
  const headers = new Headers({ 'cache-control': 'no-store' });
  const contentType = upstream.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  const setCookies = upstream.headers.getSetCookie?.() ?? [];
  for (const cookie of setCookies) headers.append('set-cookie', cookie);
  return new Response([204, 205, 304].includes(upstream.status) ? null : body, {
    status: upstream.status,
    headers,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
