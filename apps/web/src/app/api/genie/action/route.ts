import { apiRequest, jsonOrError, trustedBrowserOrigin } from '@/lib/backend';
import { openConversationState, sealConversationState } from '@/lib/conversation-state';
import { callWithConstraints, withMcp, type ToolName } from '@/lib/mcp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null ? (value as JsonObject) : {};
}

export async function POST(request: Request) {
  if (!trustedBrowserOrigin(request)) {
    return Response.json({ error: 'Request origin is not allowed.' }, { status: 403 });
  }
  let body: JsonObject;
  try {
    body = object(await request.json());
  } catch {
    return Response.json({ error: 'Invalid action.' }, { status: 400 });
  }
  const tool = body.tool;
  const allowed: ToolName[] = [
    'get_menu',
    'add_to_cart',
    'view_cart',
    'preview_order',
    'track_order',
    'cancel_order',
  ];
  if (typeof tool !== 'string' || !allowed.includes(tool as ToolName)) {
    return Response.json({ error: 'This action is not available.' }, { status: 400 });
  }
  const args = object(body.arguments);
  const tokenResponse = await apiRequest(request, '/api/auth/mcp-token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  const tokenData = object(await jsonOrError(tokenResponse));
  if (!tokenResponse.ok || typeof tokenData.token !== 'string') {
    return Response.json(
      { error: 'Please sign in again to use Genie.' },
      { status: tokenResponse.status || 401 },
    );
  }
  try {
    const result = await withMcp(tokenData.token, (call) =>
      callWithConstraints(call, tool as ToolName, args),
    );
    if (tool === 'add_to_cart' && typeof body.conversationId === 'string') {
      const conversationResponse = await apiRequest(
        request,
        `/api/conversations/${encodeURIComponent(body.conversationId)}`,
      );
      const conversation = object(await jsonOrError(conversationResponse));
      await apiRequest(
        request,
        `/api/conversations/${encodeURIComponent(body.conversationId)}/state`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            stateJson: sealConversationState({
              ...openConversationState(conversation.stateJson),
              pendingPreview: undefined,
            }),
          }),
        },
      );
    }
    const pricing =
      typeof result.pricing === 'object' && result.pricing !== null
        ? (result.pricing as Record<string, unknown>)
        : {};
    const visible: Record<string, unknown> = {
      ...result,
      ...(tool === 'add_to_cart' || tool === 'view_cart'
        ? {
            items: Array.isArray(result.items)
              ? result.items.map((value) => {
                  const item =
                    typeof value === 'object' && value !== null
                      ? (value as Record<string, unknown>)
                      : {};
                  return { ...item, dishName: item.name };
                })
              : [],
            subtotalPaise: pricing.subtotalPaise,
            totalPaise: pricing.totalPaise,
          }
        : {}),
    };
    delete visible.confirmationId;
    return Response.json(visible, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'The ordering tool failed.' },
      { status: 400 },
    );
  }
}
