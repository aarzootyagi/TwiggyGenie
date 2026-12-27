import { apiRequest, jsonOrError, trustedBrowserOrigin } from '@/lib/backend';
import { createConfiguredModelAdapter, runAgentTurn, safeModelToolResult } from '@/lib/agent';
import { restaurantResultsIntroduction } from '@/lib/restaurant-results';
import {
  openConversationState,
  sealConversationState,
  type ActiveConstraints,
  type ConversationState,
} from '@/lib/conversation-state';
import { isRetryOfLastUserMessage } from '@/lib/chat-retry';
import {
  menuCardFromResult,
  mergeMenuCard,
  mergeRestaurantCards,
  restaurantCardsFromSearch,
  type CardGroup,
} from '@/lib/catalogue-cards';
import { callWithConstraints, withMcp, type ToolName } from '@/lib/mcp';
import { extractSearchDirectives, isProfilePreferenceOnlyRequest } from '@/lib/search-directives';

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
        event(controller, { type: 'conversation', id: conversationId });
        const storedMessages = Array.isArray(storedConversation.messages)
          ? storedConversation.messages.map(object)
          : [];
        const retryingUnansweredMessage = isRetryOfLastUserMessage(storedMessages, message);
        if (!retryingUnansweredMessage) {
          await apiJson(request, `/api/conversations/${conversationId}/messages`, 'POST', {
            role: 'USER',
            content: message,
          });
        }
        const directives = extractSearchDirectives(message);
        if (isProfilePreferenceOnlyRequest(message)) {
          const profilePatch = {
            ...(directives.profileBudgetRupees === undefined
              ? {}
              : { budget: directives.profileBudgetRupees }),
            ...(directives.profileCity === undefined ? {} : { city: directives.profileCity }),
          };
          await apiJson(request, '/api/me/profile', 'PATCH', profilePatch);
          const updatedConstraints = { ...storedState.activeConstraints };
          delete updatedConstraints.maxBudgetRupees;
          if (directives.profileCity !== undefined) delete updatedConstraints.city;
          await savePendingPreview(request, conversationId, {
            ...storedState,
            activeConstraints: updatedConstraints,
            pendingPreview: undefined,
          });
          const confirmation =
            directives.profileBudgetRupees !== undefined
              ? `Your saved default budget is now ₹${directives.profileBudgetRupees}. This is separate from a temporary budget used only to search.`
              : `Your delivery city is now ${directives.profileCity}.`;
          await apiJson(request, `/api/conversations/${conversationId}/messages`, 'POST', {
            role: 'ASSISTANT',
            content: confirmation,
          });
          event(controller, { type: 'delta', text: confirmation });
          event(controller, { type: 'done' });
          return;
        }
        const token = await bridgeToken(request);
        const activeConstraints: ActiveConstraints = {
          ...storedState.activeConstraints,
        };
        if (directives.budgetRupees !== undefined) {
          if (directives.budgetRupees === null) {
            delete activeConstraints.maxBudgetRupees;
            activeConstraints.ignoreBudget = true;
          } else {
            activeConstraints.maxBudgetRupees = directives.budgetRupees;
            delete activeConstraints.ignoreBudget;
          }
        }
        if (directives.searchCity !== undefined) {
          if (directives.searchCity === null) delete activeConstraints.city;
          else activeConstraints.city = directives.searchCity;
        }
        const model = await createConfiguredModelAdapter();
        let cart: unknown;
        let preview: unknown;
        let options: CardGroup[] = [];
        let hasStructuredRestaurantCards = false;
        const historyMessages = retryingUnansweredMessage
          ? storedMessages.slice(0, -1)
          : storedMessages;
        const history = historyMessages
          .map((value) => object(value))
          .filter(
            (item) =>
              (item.role === 'USER' || item.role === 'ASSISTANT') &&
              typeof item.content === 'string',
          )
          .map((item) => ({
            role: item.role === 'USER' ? ('user' as const) : ('assistant' as const),
            content: item.content as string,
          }));
        const result = await withMcp(token, async (call, tools) =>
          runAgentTurn({
            history,
            message,
            constraints: activeConstraints,
            tools,
            complete: model.complete,
            stream: model.stream,
            onDelta: (text) => {
              if (!hasStructuredRestaurantCards) event(controller, { type: 'delta', text });
            },
            onToolStart: (name) => event(controller, { type: 'tool', name, status: 'running' }),
            onToolFinish: (name, toolResult, failed) => {
              event(controller, {
                type: 'tool',
                name,
                status: failed ? 'failed' : 'done',
                ...(toolResult ? { summary: safeToolSummary(name, toolResult) } : {}),
              });
            },
            callTool: async (name, args) => {
              if (directives.budgetRupees === null) {
                delete args.maxBudgetRupees;
                delete args.maxDishPriceRupees;
                if (name === 'search_restaurants' || name === 'get_menu') args.ignoreBudget = true;
              } else if (typeof directives.budgetRupees === 'number') {
                delete args.ignoreBudget;
                if (name === 'search_restaurants') args.maxBudgetRupees = directives.budgetRupees;
                else if (name === 'get_menu') args.maxDishPriceRupees = directives.budgetRupees;
              }
              if (name === 'search_restaurants') {
                if (directives.cuisine === null) delete args.cuisine;
                else if (directives.cuisine !== undefined) args.cuisine = directives.cuisine;
                if (directives.searchCity === null) delete args.city;
                else if (directives.searchCity !== undefined) args.city = directives.searchCity;
              }
              for (const key of ['maxBudgetRupees', 'maxEtaMinutes', 'minSpiceLevel'] as const) {
                if (typeof args[key] === 'number') activeConstraints[key] = args[key];
              }
              if (
                (name === 'search_restaurants' || name === 'get_menu') &&
                typeof args.maxDishPriceRupees === 'number'
              ) {
                activeConstraints.maxBudgetRupees = args.maxDishPriceRupees;
              }
              await savePendingPreview(request, conversationId, {
                ...storedState,
                activeConstraints,
                pendingPreview: undefined,
              });
              try {
                const toolResult = await callWithConstraints(call, name, args, activeConstraints);
                await persistTool(
                  request,
                  conversationId,
                  name,
                  args,
                  safeToolSummary(name, toolResult),
                );
                if (name === 'view_cart' || name === 'add_to_cart') {
                  cart = cartForClient(toolResult);
                }
                if (name === 'search_restaurants') {
                  options = mergeRestaurantCards(
                    options,
                    restaurantCardsFromSearch(toolResult, activeConstraints),
                  );
                }
                if (name === 'get_menu') {
                  const menuCard = menuCardFromResult(toolResult, activeConstraints);
                  if (menuCard) options = mergeMenuCard(options, menuCard);
                }
                hasStructuredRestaurantCards = options.length > 0;
                if (name === 'preview_order') {
                  const confirmationId = toolResult.confirmationId;
                  if (
                    typeof toolResult.previewId !== 'string' ||
                    typeof confirmationId !== 'string'
                  )
                    throw new Error('The preview was incomplete. Please try again.');
                  const expiresAt =
                    typeof toolResult.expiresAt === 'string'
                      ? new Date(toolResult.expiresAt).getTime()
                      : Date.now() + 10 * 60_000;
                  await savePendingPreview(request, conversationId, {
                    activeConstraints,
                    pendingPreview: {
                      previewId: toolResult.previewId,
                      confirmationId,
                      expiresAt,
                      highValueApproved: false,
                    },
                  });
                  preview = previewForClient(toolResult);
                }
                return safeModelToolResult(name, toolResult);
              } catch (error) {
                await persistTool(request, conversationId, name, args, { failed: true }, 'FAILED');
                throw error;
              }
            },
            onPreview: async () => undefined,
          }),
        );
        const restaurantCount = new Set(options.map(({ restaurant }) => restaurant.id)).size;
        const reply =
          restaurantCount > 0 ? restaurantResultsIntroduction(restaurantCount) : result.text;
        await apiJson(request, `/api/conversations/${conversationId}/messages`, 'POST', {
          role: 'ASSISTANT',
          content: reply,
        });
        if (options.length > 0)
          event(controller, {
            type: 'results',
            cards: { options, limits: activeConstraints },
          });
        if (cart !== undefined) event(controller, { type: 'cart', cart });
        if (preview !== undefined) event(controller, { type: 'preview', preview });
        if (restaurantCount > 0) {
          event(controller, { type: 'delta', text: reply });
        } else if (result.preview) {
          for (let index = 0; index < reply.length; index += 28)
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
