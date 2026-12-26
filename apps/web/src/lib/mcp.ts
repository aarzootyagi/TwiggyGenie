import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ActiveConstraints } from './conversation-state';

export type ToolName =
  | 'search_restaurants'
  | 'get_menu'
  | 'add_to_cart'
  | 'view_cart'
  | 'preview_order'
  | 'place_order'
  | 'track_order'
  | 'cancel_order';

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

const allowedTools = new Set<ToolName>([
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
]);

export const MCP_REQUEST_TIMEOUT_MS = 15_000;

export async function callWithConstraints(
  call: (name: ToolName, args: Record<string, unknown>) => Promise<Record<string, unknown>>,
  name: ToolName,
  suppliedArgs: Record<string, unknown>,
  constraints: ActiveConstraints = {},
): Promise<Record<string, unknown>> {
  const args = { ...suppliedArgs };
  if (name === 'search_restaurants' && constraints.city !== undefined) args.city = constraints.city;
  if ((name === 'search_restaurants' || name === 'get_menu') && constraints.ignoreBudget === true) {
    args.ignoreBudget = true;
    delete args.maxBudgetRupees;
    delete args.maxDishPriceRupees;
  }
  if (name === 'add_to_cart') delete args.ignoreBudget;
  if (name === 'search_restaurants' || name === 'get_menu' || name === 'add_to_cart') {
    if (constraints.maxBudgetRupees !== undefined) {
      const key =
        name === 'search_restaurants' || name === 'add_to_cart'
          ? 'maxBudgetRupees'
          : 'maxDishPriceRupees';
      const supplied = args[key];
      args[key] =
        typeof supplied === 'number'
          ? Math.min(supplied, constraints.maxBudgetRupees)
          : constraints.maxBudgetRupees;
    }
    if (constraints.maxEtaMinutes !== undefined) {
      const supplied = args.maxEtaMinutes;
      args.maxEtaMinutes =
        typeof supplied === 'number'
          ? Math.min(supplied, constraints.maxEtaMinutes)
          : constraints.maxEtaMinutes;
    }
    if (constraints.minSpiceLevel !== undefined && name !== 'add_to_cart') {
      const supplied = args.minSpiceLevel;
      args.minSpiceLevel =
        typeof supplied === 'number'
          ? Math.max(supplied, constraints.minSpiceLevel)
          : constraints.minSpiceLevel;
    }
    if (constraints.minSpiceLevel !== undefined && name === 'add_to_cart')
      args.minSpiceLevel = constraints.minSpiceLevel;
  }
  if (name === 'add_to_cart' && typeof args.minSpiceLevel === 'number') {
    const dishId = args.dishId;
    const minSpiceLevel = args.minSpiceLevel;
    delete args.minSpiceLevel;
    const search = await call('search_restaurants', {
      ...(constraints.city === undefined ? {} : { city: constraints.city }),
      ...(typeof args.maxBudgetRupees === 'number'
        ? { maxBudgetRupees: args.maxBudgetRupees }
        : {}),
      ...(typeof args.maxEtaMinutes === 'number' ? { maxEtaMinutes: args.maxEtaMinutes } : {}),
      minSpiceLevel,
      limit: 20,
    });
    const restaurants = Array.isArray(search.restaurants)
      ? search.restaurants.map((item) =>
          typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {},
        )
      : [];
    let eligible = false;
    for (const match of restaurants) {
      const restaurant =
        typeof match.restaurant === 'object' && match.restaurant !== null
          ? (match.restaurant as Record<string, unknown>)
          : {};
      if (typeof restaurant.id !== 'string') continue;
      const menu = await call('get_menu', {
        restaurantId: restaurant.id,
        minSpiceLevel,
        ...(typeof args.maxEtaMinutes === 'number' ? { maxEtaMinutes: args.maxEtaMinutes } : {}),
        ...(typeof args.maxBudgetRupees === 'number'
          ? { maxDishPriceRupees: args.maxBudgetRupees }
          : {}),
        limit: 50,
      });
      const dishes = Array.isArray(menu.dishes) ? menu.dishes : [];
      if (
        dishes.some(
          (value) =>
            typeof value === 'object' &&
            value !== null &&
            (value as Record<string, unknown>).id === dishId,
        )
      ) {
        eligible = true;
        break;
      }
    }
    if (!eligible) throw new Error('That dish no longer meets the active search constraints.');
  }
  return call(name, args);
}

export async function withMcp<T>(
  token: string,
  run: (
    call: (name: ToolName, args: Record<string, unknown>) => Promise<Record<string, unknown>>,
    tools: McpToolDefinition[],
  ) => Promise<T>,
): Promise<T> {
  const endpoint = process.env.MCP_URL ?? 'http://localhost:4001/mcp';
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-genie-web', version: '0.1.0' });
  await client.connect(transport);
  try {
    const listing = await client.listTools(undefined, { timeout: MCP_REQUEST_TIMEOUT_MS });
    const available = new Set(listing.tools.map((tool) => tool.name));
    for (const name of allowedTools) {
      if (!available.has(name)) throw new Error(`Required MCP capability is unavailable: ${name}`);
    }
    const definitions = listing.tools.map((tool) => ({
      name: tool.name,
      ...(tool.description === undefined ? {} : { description: tool.description }),
      inputSchema: tool.inputSchema as Record<string, unknown>,
    }));
    return await run(async (name, args) => {
      if (!allowedTools.has(name) || !available.has(name))
        throw new Error('Tool is not allowlisted.');
      const result = await client.callTool({ name, arguments: args }, undefined, {
        timeout: MCP_REQUEST_TIMEOUT_MS,
      });
      const content = result.structuredContent;
      if (result.isError === true) {
        const structuredError =
          typeof content === 'object' && content !== null
            ? (content as { error?: { message?: unknown } }).error?.message
            : undefined;
        const text = Array.isArray(result.content)
          ? result.content.find((item) => item.type === 'text')?.text
          : undefined;
        let textError: unknown;
        if (typeof text === 'string') {
          try {
            textError = (JSON.parse(text) as { message?: unknown }).message;
          } catch {
            textError = undefined;
          }
        }
        const message =
          typeof structuredError === 'string'
            ? structuredError
            : typeof textError === 'string'
              ? textError
              : 'MCP tool failed.';
        throw new Error(message);
      }
      if (typeof content === 'object' && content !== null) {
        const structured = content as Record<string, unknown>;
        return structured;
      }
      const contents = Array.isArray(result.content)
        ? (result.content as Array<{ type: string; text?: string }>)
        : [];
      const text = contents.find((item) => item.type === 'text');
      if (text?.type === 'text' && typeof text.text === 'string') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text.text) as unknown;
        } catch {
          throw new Error('MCP returned an invalid tool result.');
        }
        if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>;
      }
      throw new Error('MCP returned an empty tool result.');
    }, definitions);
  } finally {
    await client.close();
    await transport.close();
  }
}
