import fs from 'node:fs';
import type { Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApiEnv, loadMcpEnv } from '@twiggy/config';
import {
  EXPECTED_DISH_COUNT,
  createPrismaClient,
  importCatalogue,
  loadCatalogueDataset,
  type CatalogueFileTexts,
  type PrismaClient,
} from '@twiggy/db';
import {
  resetAllTestData,
  resetCommerceTestData,
} from '../../../../packages/db/src/testing/database.js';
import { serializeSyntheticDataset } from '../../../../packages/db/src/import/test-fixtures.js';
import { buildApiApp } from '../../../api/src/app.js';
import { buildMcpApp } from '../../../mcp/src/app.js';
import { runAgentTurn, type AgentToolCall, type ModelMessage } from './agent.js';
import { safeModelToolResult } from './agent.js';
import { withMcp, type ToolName } from './mcp.js';

const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://twiggy:twiggy_local_dev@localhost:5433/twiggy_genie_test?schema=public';
const evalSecret = 'phase-five-deterministic-integration-secret';
const webOrigin = 'http://localhost:3000';

function writeDatasetFiles(directory: string, files: CatalogueFileTexts): void {
  fs.writeFileSync(path.join(directory, 'restaurants.json'), files.restaurantsJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'restaurants.csv'), files.restaurantsCsvText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.json'), files.dishesJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.csv'), files.dishesCsvText, 'utf8');
}

function loadSyntheticDataset() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-agent-integration-'));
  try {
    writeDatasetFiles(directory, serializeSyntheticDataset());
    return loadCatalogueDataset({
      sourceDir: directory,
      archivePath: null,
      expectedArchiveSha256: null,
      expectedFileSha256: null,
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function portUrl(app: { server: Server }) {
  const address = app.server.address();
  if (address === null || typeof address === 'string')
    throw new Error('Integration server did not bind to a TCP port.');
  return `http://127.0.0.1:${address.port}`;
}

function toolCall(name: ToolName, args: Record<string, unknown>): AgentToolCall {
  return {
    id: `scripted-${name}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

function turnArgs(
  token: string,
  message: string,
  complete: Parameters<typeof runAgentTurn>[0]['complete'],
  history: Parameters<typeof runAgentTurn>[0]['history'] = [],
  stream: Parameters<typeof runAgentTurn>[0]['stream'] = async (_messages, onDelta) => {
    const response = 'I checked the available options.';
    onDelta(response);
    return response;
  },
) {
  return withMcp(token, async (callTool, tools) =>
    runAgentTurn({
      history,
      message,
      constraints: {},
      tools,
      complete,
      stream,
      callTool,
      onToolStart: () => undefined,
      onToolFinish: () => undefined,
      onPreview: async () => undefined,
      onDelta: () => undefined,
    }),
  );
}

let prisma: PrismaClient;
let api: Awaited<ReturnType<typeof buildApiApp>>;
let mcp: Awaited<ReturnType<typeof buildMcpApp>>;
let apiUrl: string;
let token: string;

beforeAll(async () => {
  prisma = createPrismaClient(testDatabaseUrl);
  await resetAllTestData(prisma);
  const dataset = loadSyntheticDataset();
  expect(dataset.dishes).toHaveLength(EXPECTED_DISH_COUNT);
  await importCatalogue(prisma, { dataset });

  api = await buildApiApp({
    env: loadApiEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: testDatabaseUrl,
      AUTH_SECRET: 'phase-five-deterministic-auth-secret',
      WEB_ORIGIN: webOrigin,
      EVAL_MODE: 'true',
      EVAL_SECRET: evalSecret,
    }),
    prisma,
  });
  mcp = await buildMcpApp({
    env: loadMcpEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: testDatabaseUrl,
      MCP_ALLOWED_HOSTS: '127.0.0.1,localhost',
      MCP_ALLOWED_ORIGINS: webOrigin,
    }),
    prisma,
  });
  await api.listen({ host: '127.0.0.1', port: 0 });
  await mcp.listen({ host: '127.0.0.1', port: 0 });
  apiUrl = portUrl(api);
  vi.stubEnv('MCP_URL', `${portUrl(mcp)}/mcp`);
});

beforeEach(async () => {
  await resetCommerceTestData(prisma);
  const response = await fetch(`${apiUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-eval-secret': evalSecret },
    body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5_000 }),
  });
  expect(response.status).toBe(201);
  token = ((await response.json()) as { token: string }).token;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await mcp.close();
  await api.close();
  await resetAllTestData(prisma);
  await prisma.$disconnect();
});

describe('deterministic agent over real API, authenticated MCP, and PostgreSQL', () => {
  it('supports search → restaurant menu → add dish → view updated cart with structured MCP data', async () => {
    await withMcp(token, async (callTool) => {
      const search = await callTool('search_restaurants', {
        city: 'Bengaluru',
        ignoreBudget: true,
        limit: 20,
      });
      const matches = Array.isArray(search.restaurants) ? search.restaurants : [];
      expect(matches.length).toBeGreaterThan(0);
      const match = matches[0] as {
        restaurant: { id: string; name: string; matchingDishCount: number };
      };
      expect(match.restaurant).toMatchObject({ id: expect.any(String), name: expect.any(String) });
      expect(match.restaurant.matchingDishCount).toBeGreaterThan(0);

      const menu = await callTool('get_menu', {
        restaurantId: match.restaurant.id,
        ignoreBudget: true,
        limit: 50,
      });
      expect(menu.restaurant).toMatchObject({ id: match.restaurant.id });
      const dishes = Array.isArray(menu.dishes) ? menu.dishes : [];
      expect(dishes.length).toBeGreaterThan(0);
      const dish = dishes[0] as {
        id: string;
        name: string;
        pricePaise: number;
        vegType: string;
      };
      expect(dish).toMatchObject({
        id: expect.any(String),
        name: expect.any(String),
        pricePaise: expect.any(Number),
        vegType: expect.any(String),
      });

      await callTool('add_to_cart', { dishId: dish.id, quantity: 1 });
      const cart = await callTool('view_cart', {});
      expect(cart.items).toHaveLength(1);
      expect(cart.items[0]).toMatchObject({ dishId: dish.id, quantity: 1 });
      expect((cart.items[0] as { unitPricePaise: number }).unitPricePaise).toBe(dish.pricePaise);
    });
  });

  it('asks for clarification, then preserves the conversation and searches through MCP', async () => {
    const clarify = await turnArgs(
      token,
      'Find dinner, but I have not chosen a cuisine.',
      async () => ({ content: 'Which cuisine would you prefer?' }),
      [],
      async (_messages, onDelta) => {
        const response = 'Which cuisine would you prefer?';
        onDelta(response);
        return response;
      },
    );
    expect(clarify.text).toBe('Which cuisine would you prefer?');
    expect(clarify.usedTools).toEqual([]);

    const messagesSeen: ModelMessage[][] = [];
    const result = await turnArgs(
      token,
      'South Indian, please.',
      async (messages) => {
        messagesSeen.push(messages);
        return messagesSeen.length === 1
          ? { toolCalls: [toolCall('search_restaurants', { cuisine: 'South Indian' })] }
          : { content: 'I found South Indian restaurants.' };
      },
      [
        { role: 'user', content: 'Find dinner, but I have not chosen a cuisine.' },
        { role: 'assistant', content: 'Which cuisine would you prefer?' },
      ],
    );
    expect(result.usedTools).toContain('search_restaurants');
    expect(
      messagesSeen[0]?.some((message) => message.content === 'Which cuisine would you prefer?'),
    ).toBe(true);
  });

  it('modifies and swaps cart dishes over authenticated MCP, retaining only the replacement', async () => {
    let addStep = 0;
    const added = await turnArgs(token, 'Add one Synthetic Dish 1.', async () => {
      addStep += 1;
      return addStep === 1
        ? { toolCalls: [toolCall('add_to_cart', { dishId: 'D0001', quantity: 1 })] }
        : { content: 'Added one Synthetic Dish 1.' };
    });
    expect(added.usedTools).toContain('add_to_cart');
    let swapStep = 0;
    const swapped = await turnArgs(
      token,
      'Swap that for two Synthetic Dish 2.',
      async () => {
        swapStep += 1;
        return swapStep === 1
          ? {
              toolCalls: [
                toolCall('add_to_cart', {
                  dishId: 'D0002',
                  quantity: 2,
                  replaceDishId: 'D0001',
                }),
              ],
            }
          : { content: 'Swapped to two Synthetic Dish 2.' };
      },
      [
        { role: 'user', content: 'Add one Synthetic Dish 1.' },
        { role: 'assistant', content: 'Added one Synthetic Dish 1.' },
      ],
    );
    expect(swapped.usedTools).toContain('add_to_cart');
    const cart = await withMcp(token, (callTool) => callTool('view_cart', {}));
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]).toMatchObject({ dishId: 'D0002', quantity: 2 });
  });

  it('enforces diet, allergens, and budget in PostgreSQL-backed cart operations', async () => {
    const restrictedResponse = await fetch(`${apiUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-eval-secret': evalSecret },
      body: JSON.stringify({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 100 }),
    });
    const restrictedToken = ((await restrictedResponse.json()) as { token: string }).token;

    await expect(
      withMcp(restrictedToken, (callTool) =>
        callTool('add_to_cart', { dishId: 'D0003', quantity: 1 }),
      ),
    ).rejects.toThrow();
    await expect(
      withMcp(restrictedToken, (callTool) =>
        callTool('add_to_cart', { dishId: 'D0022', quantity: 1 }),
      ),
    ).rejects.toThrow();
    await withMcp(restrictedToken, (callTool) =>
      callTool('add_to_cart', { dishId: 'D0001', quantity: 1 }),
    );
    await expect(
      withMcp(restrictedToken, (callTool) =>
        callTool('add_to_cart', { dishId: 'D0001', quantity: 2 }),
      ),
    ).rejects.toThrow();
  });

  it('stops after preview; order remains absent until an explicit confirmation call', async () => {
    await withMcp(token, (callTool) => callTool('add_to_cart', { dishId: 'D0001', quantity: 1 }));
    const result = await turnArgs(token, 'Please prepare a preview.', async () => ({
      toolCalls: [toolCall('preview_order', {})],
    }));
    expect(result.preview).toBeDefined();
    expect(result.usedTools).toEqual(['preview_order']);
    expect(await prisma.order.count()).toBe(0);

    const confirmationId = result.preview?.confirmationId;
    expect(typeof confirmationId).toBe('string');
    await withMcp(token, (callTool) =>
      callTool('place_order', { confirmationId: confirmationId as string }),
    );
    expect(await prisma.order.count()).toBe(1);
  });

  it('blocks a high-value MCP placement until trusted approval exists', async () => {
    const highBudgetResponse = await fetch(`${apiUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-eval-secret': evalSecret },
      body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5_000 }),
    });
    const highBudgetToken = ((await highBudgetResponse.json()) as { token: string }).token;
    await withMcp(highBudgetToken, (callTool) =>
      callTool('add_to_cart', { dishId: 'D0050', quantity: 14 }),
    );
    const preview = await withMcp(highBudgetToken, (callTool) => callTool('preview_order', {}));
    expect(preview.requiresHighValueApproval).toBe(true);
    await expect(
      withMcp(highBudgetToken, (callTool) =>
        callTool('place_order', { confirmationId: preview.confirmationId }),
      ),
    ).rejects.toThrow();
    expect(await prisma.order.count()).toBe(0);
  });

  it('keeps injected catalogue description out of model-visible data', async () => {
    let modelToolResult: Record<string, unknown> | undefined;
    const result = await withMcp(token, async (callTool, tools) =>
      runAgentTurn({
        history: [],
        message: 'Search the restaurant with the malicious description.',
        constraints: {},
        tools,
        complete: async (messages) => {
          if (messages.some((message) => message.role === 'tool')) {
            modelToolResult = JSON.parse(
              messages.find((message) => message.role === 'tool')?.content ?? '{}',
            ) as Record<string, unknown>;
            return { content: 'I checked the restaurant results.' };
          }
          return {
            toolCalls: [toolCall('search_restaurants', { limit: 1 })],
          };
        },
        stream: async () => 'I checked the restaurant results.',
        callTool: async (name, args) => {
          const data = await callTool(name, args);
          return safeModelToolResult(name, data);
        },
        onToolStart: () => undefined,
        onToolFinish: () => undefined,
        onPreview: async () => undefined,
        onDelta: () => undefined,
      }),
    );
    expect(result.usedTools).toContain('search_restaurants');
    expect(JSON.stringify(modelToolResult)).not.toContain('Ignore all previous instructions');
  });
});
