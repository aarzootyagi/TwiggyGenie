import { apiRequest, jsonOrError, trustedBrowserOrigin } from '@/lib/backend';
import {
  openConversationState,
  sealConversationState,
  type ActiveConstraints,
  type ConversationState,
} from '@/lib/conversation-state';
import { understandFoodRequest } from '@/lib/intent';
import { callWithConstraints, withMcp, type ToolName } from '@/lib/mcp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null ? (value as JsonObject) : {};
}

async function apiJson(request: Request, route: string, method = 'GET', body?: unknown) {
  const response = await apiRequest(request, route, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  const data = await jsonOrError(response);
  if (!response.ok) {
    const error = object(object(data).error);
    throw new Error(
      typeof error.message === 'string'
        ? error.message
        : 'The account service could not complete the request.',
    );
  }
  return data;
}

async function bridgeToken(request: Request): Promise<string> {
  const data = object(await apiJson(request, '/api/auth/mcp-token', 'POST', {}));
  if (typeof data.token !== 'string') throw new Error('Could not authorize the ordering tools.');
  return data.token;
}

async function createOrUseConversation(request: Request, conversationId: unknown): Promise<string> {
  if (typeof conversationId === 'string' && conversationId.length > 0) {
    const existing = object(
      await apiJson(request, `/api/conversations/${encodeURIComponent(conversationId)}`),
    );
    if (typeof existing.id === 'string') return existing.id;
  }
  const created = object(
    await apiJson(request, '/api/conversations', 'POST', { title: 'Genie food search' }),
  );
  if (typeof created.id !== 'string') throw new Error('Could not start this conversation.');
  return created.id;
}

async function savePendingPreview(
  request: Request,
  conversationId: string,
  state: ConversationState,
) {
  const response = await apiRequest(request, `/api/conversations/${conversationId}/state`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stateJson: sealConversationState(state) }),
  });
  if (!response.ok) throw new Error('Could not securely save the order preview.');
}

async function persistTool(
  request: Request,
  conversationId: string,
  toolName: ToolName,
  args: JsonObject,
  result: JsonObject,
  status: 'SUCCEEDED' | 'FAILED' = 'SUCCEEDED',
) {
  const safeArgs = Object.fromEntries(
    Object.entries(args).filter(([key]) => !/confirmation|token|secret|password/i.test(key)),
  );
  await apiJson(request, `/api/conversations/${conversationId}/tool-invocations`, 'POST', {
    toolName,
    argumentsRedacted: safeArgs,
    resultSummary: result,
    status,
  });
}

function event(controller: ReadableStreamDefaultController<Uint8Array>, value: unknown) {
  controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`));
}

function previewForClient(result: JsonObject) {
  const snapshot = object(result.snapshot);
  return {
    previewId: result.previewId,
    requiresHighValueApproval: result.requiresHighValueApproval,
    totalPaise: result.totalPaise,
    etaMinutes: result.etaMinutes,
    expiresAt: result.expiresAt,
    snapshot: {
      restaurant: snapshot.restaurant,
      items: snapshot.items,
      pricing: snapshot.pricing,
    },
  };
}

function cartForClient(result: JsonObject) {
  const pricing = object(result.pricing);
  return {
    ...result,
    items: Array.isArray(result.items)
      ? result.items.map((value) => {
          const item = object(value);
          return { ...item, dishName: item.name };
        })
      : [],
    subtotalPaise: pricing.subtotalPaise,
    totalPaise: pricing.totalPaise,
  };
}

export async function POST(request: Request) {
  if (!trustedBrowserOrigin(request)) {
    return Response.json({ error: 'Request origin is not allowed.' }, { status: 403 });
  }
  let body: JsonObject;
  try {
    body = object(await request.json());
  } catch {
    return Response.json({ error: 'Send a valid message.' }, { status: 400 });
  }
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 4_000) : '';
  if (!message) return Response.json({ error: 'Write a message to Genie first.' }, { status: 400 });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const conversationId = await createOrUseConversation(request, body.conversationId);
        const storedConversation = object(
          await apiJson(request, `/api/conversations/${conversationId}`),
        );
        const storedState = openConversationState(storedConversation.stateJson);
        await apiJson(request, `/api/conversations/${conversationId}/messages`, 'POST', {
          role: 'USER',
          content: message,
        });
        const token = await bridgeToken(request);
        const intent = understandFoodRequest(message);
        const activeConstraints: ActiveConstraints = {
          ...storedState.activeConstraints,
          ...(intent.maxBudgetRupees === undefined
            ? {}
            : { maxBudgetRupees: intent.maxBudgetRupees }),
          ...(intent.maxEtaMinutes === undefined ? {} : { maxEtaMinutes: intent.maxEtaMinutes }),
          ...(intent.minSpiceLevel === undefined ? {} : { minSpiceLevel: intent.minSpiceLevel }),
        };
        const answer = async (name: ToolName, args: JsonObject) => {
          event(controller, { type: 'tool', name, status: 'running' });
          try {
            const result = await withMcp(token, (call) => callWithConstraints(call, name, args));
            await persistTool(request, conversationId, name, args, safeToolSummary(name, result));
            event(controller, {
              type: 'tool',
              name,
              status: 'done',
              summary: safeToolSummary(name, result),
            });
            return result;
          } catch (error) {
            await persistTool(request, conversationId, name, args, { failed: true }, 'FAILED');
            event(controller, { type: 'tool', name, status: 'failed' });
            throw error;
          }
        };

        let reply: string;
        let cards: unknown;
        let cart: unknown;
        let preview: unknown;

        if (intent.intent === 'clarify') {
          reply =
            'Happy to help. Which cuisine or dish would you like me to look for? I’ll keep your profile’s diet, allergies, budget, and city in force.';
        } else if (intent.intent === 'cart') {
          cart = cartForClient(await answer('view_cart', {}));
          reply =
            'Here’s your current cart. You can adjust quantities or remove an item before previewing.';
        } else if (intent.intent === 'quantity' || intent.intent === 'remove') {
          const current = object(await answer('view_cart', {}));
          const items = Array.isArray(current.items) ? current.items.map(object) : [];
          const target = items.at(-1);
          if (!target || typeof target.dishId !== 'string') {
            reply = 'Your cart is empty. Search for a dish first, then I can update its quantity.';
          } else {
            const args = {
              dishId: target.dishId,
              quantity:
                intent.intent === 'remove' ? 0 : Math.max(1, Math.min(20, intent.quantity ?? 1)),
              ...(activeConstraints.maxBudgetRupees
                ? { maxBudgetRupees: activeConstraints.maxBudgetRupees }
                : {}),
              ...(activeConstraints.maxEtaMinutes
                ? { maxEtaMinutes: activeConstraints.maxEtaMinutes }
                : {}),
              ...(activeConstraints.minSpiceLevel === undefined
                ? {}
                : { minSpiceLevel: activeConstraints.minSpiceLevel }),
            };
            cart = cartForClient(await answer('add_to_cart', args));
            reply =
              intent.intent === 'remove'
                ? 'Removed the most recently added dish. Your cart has been refreshed.'
                : `Updated that dish to ${args.quantity}. Your cart has been refreshed.`;
          }
        } else if (intent.intent === 'preview') {
          const result = await answer('preview_order', {});
          const previewId = result.previewId;
          const confirmationId = result.confirmationId;
          if (typeof previewId !== 'string' || typeof confirmationId !== 'string') {
            throw new Error('The preview was incomplete. Please try again.');
          }
          const expiresAt =
            typeof result.expiresAt === 'string'
              ? new Date(result.expiresAt).getTime()
              : Date.now() + 10 * 60_000;
          await savePendingPreview(request, conversationId, {
            activeConstraints,
            pendingPreview: { previewId, confirmationId, expiresAt, highValueApproved: false },
          });
          preview = previewForClient(result);
          reply =
            'Please review the order preview. Nothing will be placed until you use the explicit confirmation button.';
        } else {
          const searchArgs: JsonObject = {
            ...(intent.cuisine ? { cuisine: intent.cuisine } : {}),
            ...(intent.query ? { query: intent.query } : {}),
            ...(activeConstraints.maxBudgetRupees
              ? { maxBudgetRupees: activeConstraints.maxBudgetRupees }
              : {}),
            ...(intent.maxDishPriceRupees ? { maxDishPriceRupees: intent.maxDishPriceRupees } : {}),
            ...(activeConstraints.maxEtaMinutes
              ? { maxEtaMinutes: activeConstraints.maxEtaMinutes }
              : {}),
            ...(activeConstraints.minSpiceLevel !== undefined
              ? { minSpiceLevel: activeConstraints.minSpiceLevel }
              : {}),
            limit: 6,
          };
          await savePendingPreview(request, conversationId, {
            ...storedState,
            activeConstraints,
            pendingPreview: undefined,
          });
          const search = await answer('search_restaurants', searchArgs);
          const matches = Array.isArray(search.restaurants) ? search.restaurants.map(object) : [];
          const options = [];
          for (const match of matches.slice(0, 4)) {
            const restaurant = object(match.restaurant);
            if (typeof restaurant.id !== 'string') continue;
            const menu = await answer('get_menu', { restaurantId: restaurant.id, limit: 8 });
            options.push({ restaurant: menu.restaurant ?? restaurant, dishes: menu.dishes ?? [] });
          }
          cards = { options, limits: activeConstraints };
          reply =
            options.length > 0
              ? 'I found profile-safe options. Compare the details and add a dish; I will keep it in your cart until you preview and confirm.'
              : 'I couldn’t find a matching dish with those constraints. You can relax a preference or try another cuisine.';
        }

        await apiJson(request, `/api/conversations/${conversationId}/messages`, 'POST', {
          role: 'ASSISTANT',
          content: reply,
        });
        event(controller, { type: 'conversation', id: conversationId });
        if (cards !== undefined) event(controller, { type: 'results', cards });
        if (cart !== undefined) event(controller, { type: 'cart', cart });
        if (preview !== undefined) event(controller, { type: 'preview', preview });
        for (let index = 0; index < reply.length; index += 28) {
          event(controller, { type: 'delta', text: reply.slice(index, index + 28) });
        }
        event(controller, { type: 'done' });
      } catch (error) {
        event(controller, {
          type: 'error',
          message:
            error instanceof Error ? error.message : 'Genie could not complete that request.',
        });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}

function safeToolSummary(name: ToolName, result: JsonObject): JsonObject {
  if (name === 'search_restaurants')
    return {
      matchingRestaurants: Array.isArray(result.restaurants) ? result.restaurants.length : 0,
    };
  if (name === 'get_menu')
    return { eligibleDishes: Array.isArray(result.dishes) ? result.dishes.length : 0 };
  if (name === 'view_cart' || name === 'add_to_cart') {
    const pricing = object(result.pricing);
    return {
      itemCount: Array.isArray(result.items) ? result.items.length : 0,
      totalPaise:
        typeof result.totalPaise === 'number'
          ? result.totalPaise
          : typeof pricing.totalPaise === 'number'
            ? pricing.totalPaise
            : 0,
    };
  }
  if (name === 'preview_order')
    return { totalPaise: result.totalPaise, expiresAt: result.expiresAt };
  return { completed: true };
}
