import { apiRequest, jsonOrError, jsonResponse } from '@/lib/backend';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const response = await apiRequest(request, '/api/me');
  return jsonResponse(await jsonOrError(response), response.status);
}
