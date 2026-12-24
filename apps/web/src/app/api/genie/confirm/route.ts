import { apiRequest, jsonOrError, trustedBrowserOrigin } from '@/lib/backend';
import { openConversationState, sealConversationState } from '@/lib/conversation-state';
import { withMcp } from '@/lib/mcp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject =>
  typeof value === 'object' && value !== null ? (value as JsonObject) : {};

export async function POST(request: Request) {
  if (!trustedBrowserOrigin(request)) {
    return Response.json({ error: 'Request origin is not allowed.' }, { status: 403 });
  }
  let body: JsonObject;
  try {
    body = object(await request.json());
  } catch {
    return Response.json({ error: 'Invalid confirmation request.' }, { status: 400 });
  }
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId : '';
  const step = body.step;
  if (!conversationId || (step !== 'approve' && step !== 'place')) {
    return Response.json({ error: 'Confirmation is incomplete.' }, { status: 400 });
  }
  const conversationResponse = await apiRequest(
    request,
    `/api/conversations/${encodeURIComponent(conversationId)}`,
  );
  const conversation = object(await jsonOrError(conversationResponse));
  if (!conversationResponse.ok) {
    return Response.json(
      { error: 'Conversation was not found.' },
      { status: conversationResponse.status },
    );
  }
  const state = openConversationState(conversation.stateJson);
  const pending = state.pendingPreview;
  if (!pending || pending.expiresAt <= Date.now()) {
    return Response.json(
      { error: 'This preview expired. Please create a fresh preview.' },
      { status: 409 },
    );
  }

  if (step === 'approve') {
    const upstream = await apiRequest(
      request,
      `/api/orders/preview/${encodeURIComponent(pending.previewId)}/approve`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    );
    const result = await jsonOrError(upstream);
    if (!upstream.ok) {
      const error = object(object(result).error);
      return Response.json(
        { error: typeof error.message === 'string' ? error.message : 'Trusted approval failed.' },
        { status: upstream.status },
      );
    }
    const stateResponse = await apiRequest(
      request,
      `/api/conversations/${encodeURIComponent(conversationId)}/state`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stateJson: sealConversationState({
            ...state,
            pendingPreview: { ...pending, highValueApproved: true },
          }),
        }),
      },
    );
    if (!stateResponse.ok)
      return Response.json({ error: 'Could not save approval state.' }, { status: 500 });
    return Response.json({ approved: true, totalPaise: object(result).totalPaise });
  }

  try {
    const detailsResponse = await apiRequest(
      request,
      `/api/orders/preview/${encodeURIComponent(pending.previewId)}`,
    );
    const details = object(await jsonOrError(detailsResponse));
    if (!detailsResponse.ok)
      return Response.json(
        { error: 'Order preview was not found.' },
        { status: detailsResponse.status },
      );
    if (details.requiresHighValueApproval === true && details.highValueApprovedAt == null) {
      return Response.json(
        { error: 'Use the separate high-value approval step before placing this order.' },
        { status: 409 },
      );
    }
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
    const order = await withMcp(tokenData.token, (call) =>
      call('place_order', {
        confirmationId: pending.confirmationId,
      }),
    );
    const stateResponse = await apiRequest(
      request,
      `/api/conversations/${encodeURIComponent(conversationId)}/state`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stateJson: sealConversationState({ ...state, pendingPreview: undefined }),
        }),
      },
    );
    if (!stateResponse.ok)
      return Response.json(
        { error: 'Order succeeded, but conversation state could not be updated.' },
        { status: 500 },
      );
    return Response.json({ order });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Order placement failed.' },
      { status: 409 },
    );
  }
}
