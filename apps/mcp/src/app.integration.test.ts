import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadMcpEnv } from '@twiggy/config';
import {
  EXPECTED_DISH_COUNT,
  PostgresOrderRepository,
  createPrismaClient,
  importCatalogue,
  loadCatalogueDataset,
  type CatalogueFileTexts,
  type PrismaClient,
} from '@twiggy/db';
import { hashToken } from '@twiggy/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { serializeSyntheticDataset } from '../../../packages/db/src/import/test-fixtures.js';
import {
  resetAllTestData,
  resetCommerceTestData,
} from '../../../packages/db/src/testing/database.js';
import { buildMcpApp } from './app.js';

const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://twiggy:twiggy_local_dev@localhost:5433/twiggy_genie_test?schema=public';
const allowedTools = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
];

function writeDatasetFiles(directory: string, files: CatalogueFileTexts): void {
  fs.writeFileSync(path.join(directory, 'restaurants.json'), files.restaurantsJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'restaurants.csv'), files.restaurantsCsvText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.json'), files.dishesJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.csv'), files.dishesCsvText, 'utf8');
}

function loadSyntheticDataset() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-mcp-test-'));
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

function env() {
  return loadMcpEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl,
    MCP_ALLOWED_HOSTS: '127.0.0.1,localhost',
    MCP_ALLOWED_ORIGINS: 'http://localhost:3000',
  });
}

let prisma: PrismaClient;
let app: Awaited<ReturnType<typeof buildMcpApp>>;
let baseUrl: string;

async function createToken(
  email: string,
  diet: 'VEG' | 'JAIN' | 'EGGETARIAN' | 'NONVEG',
  allergens: string[] = [],
  budgetPaise = 50_000,
  cityName = 'Bengaluru',
) {
  const user = await prisma.user.create({
    data: {
      email,
      isEvalUser: true,
      profile: {
        create: {
          name: email,
          diet,
          allergens: allergens.map((allergen) => allergen.toUpperCase()) as never[],
          cityName,
          defaultBudgetPaise: budgetPaise,
        },
      },
    },
    select: { id: true },
  });
  const token = randomBytes(32).toString('base64url');
  await prisma.apiToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      kind: 'EVAL',
      scopes: ['mcp'],
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return token;
}

async function connectClient(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-phase4-test', version: '0.1.0' });
  await client.connect(transport);
  return { client, transport };
}

function toolErrorCode(result: unknown) {
  if (typeof result !== 'object' || result === null) return undefined;
  const value = result as { structuredContent?: unknown; content?: unknown };
  const structured = value.structuredContent;
  if (typeof structured === 'object' && structured !== null) {
    const error = (structured as { error?: { code?: unknown } }).error;
    if (typeof error?.code === 'string') return error.code;
  }
  if (!Array.isArray(value.content)) return undefined;
  const text = value.content.find(
    (item): item is { type: 'text'; text: string } =>
      typeof item === 'object' &&
      item !== null &&
      (item as { type?: unknown }).type === 'text' &&
      typeof (item as { text?: unknown }).text === 'string',
  )?.text;
  if (!text) return undefined;
  try {
    const payload = JSON.parse(text) as { code?: unknown; error?: { code?: unknown } };
    if (typeof payload.code === 'string') return payload.code;
    return typeof payload.error?.code === 'string' ? payload.error.code : undefined;
  } catch {
    return undefined;
  }
}

beforeAll(async () => {
  prisma = createPrismaClient(testDatabaseUrl);
  await resetAllTestData(prisma);
  const dataset = loadSyntheticDataset();
  expect(dataset.dishes).toHaveLength(EXPECTED_DISH_COUNT);
  await importCatalogue(prisma, { dataset });
  app = await buildMcpApp({ env: env(), prisma });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string')
    throw new Error('MCP test server did not bind.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

beforeEach(async () => {
  await resetCommerceTestData(prisma);
});

afterAll(async () => {
  await app.close();
  await resetAllTestData(prisma);
  await prisma.$disconnect();
});

describe('official Streamable HTTP MCP transport', () => {
  it('finds Delhi restaurants with vegetarian dishes when the user explicitly removes the budget filter', async () => {
    const token = await createToken('delhi-veg-no-budget@example.test', 'VEG', [], 100, 'Delhi');
    const { client, transport } = await connectClient(token);
    try {
      const result = await client.callTool({
        name: 'search_restaurants',
        arguments: {
          city: 'Delhi',
          query: 'vegetarian restaurants',
          ignoreBudget: true,
        },
      });
      expect(result.isError).not.toBe(true);
      const data = result.structuredContent as {
        searchCity: string;
        restaurants: Array<{
          restaurant: { cityName: string; matchingDishCount: number };
        }>;
      };
      expect(data.searchCity).toBe('Delhi');
      expect(data.restaurants.length).toBeGreaterThan(0);
      expect(
        data.restaurants.every(
          ({ restaurant }) => restaurant.cityName === 'Delhi' && restaurant.matchingDishCount > 0,
        ),
      ).toBe(true);

      const defaultBudgetResult = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Delhi', query: 'vegetarian restaurants' },
      });
      expect(
        (defaultBudgetResult.structuredContent as { restaurants: unknown[] }).restaurants,
      ).toHaveLength(0);
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('supports temporary cross-city discovery without changing delivery or allowing cross-city ordering', async () => {
    const email = 'temporary-city@example.test';
    const token = await createToken(email, 'VEG');
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      select: { id: true, profile: { select: { cityName: true } } },
    });
    await prisma.address.create({
      data: {
        userId: user.id,
        label: 'Home',
        line1: 'Local test address',
        cityName: 'Bengaluru',
        pincode: '560001',
        isDefault: true,
      },
    });

    const { client, transport } = await connectClient(token);
    try {
      const search = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Pune' },
      });
      const searchResult = search.structuredContent as {
        searchCity: string;
        deliveryCityMatchesSearch: boolean;
        etaBasis: string;
        restaurants: Array<{ restaurant: { id: string; cityName: string } }>;
      };
      expect(searchResult.searchCity).toBe('Pune');
      expect(searchResult.deliveryCityMatchesSearch).toBe(false);
      expect(searchResult.etaBasis).toBe('city_centroid');
      expect(searchResult.restaurants.length).toBeGreaterThan(0);
      expect(searchResult.restaurants.every((item) => item.restaurant.cityName === 'Pune')).toBe(
        true,
      );

      const menu = await client.callTool({
        name: 'get_menu',
        arguments: { restaurantId: searchResult.restaurants[0]!.restaurant.id },
      });
      expect(menu.isError).not.toBe(true);
      expect(
        (menu.structuredContent as { deliveryCityMatchesSearch: boolean })
          .deliveryCityMatchesSearch,
      ).toBe(false);

      const dish = (menu.structuredContent as { dishes: Array<{ id: string }> }).dishes[0];
      expect(dish).toBeDefined();
      const add = await client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: dish!.id, quantity: 1 },
      });
      expect(add.isError).toBe(true);
      expect(toolErrorCode(add)).toBe('CITY_MISMATCH');

      const saved = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: {
          profile: { select: { cityName: true } },
          addresses: { where: { isDefault: true }, select: { cityName: true } },
        },
      });
      expect(saved.profile?.cityName).toBe('Bengaluru');
      expect(saved.addresses[0]?.cityName).toBe('Bengaluru');
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('reports liveness and verifies database readiness separately', async () => {
    const health = await app.inject({ method: 'GET', url: '/health' });
    const ready = await app.inject({ method: 'GET', url: '/ready' });

    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ status: 'ok', service: 'mcp' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({ status: 'ok', service: 'mcp', database: 'ok' });
  });

  it('requires a valid Bearer token and rejects disallowed Host and Origin headers', async () => {
    const noToken = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: `127.0.0.1:${new URL(baseUrl).port}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(noToken.status).toBe(401);
    expect(noToken.headers.get('www-authenticate')).toContain('Bearer');

    const badHost = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { host: 'attacker.example' },
      payload: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    });
    expect(badHost.statusCode).toBe(403);

    const token = await createToken('origin-check@example.test', 'VEG');
    const badOrigin = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://attacker.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(badOrigin.status).toBe(403);
  });

  it('lists exactly eight tools and executes search/menu/cart/preview/place/track/cancel over real HTTP', async () => {
    const token = await createToken('owner@example.test', 'VEG');
    const { client, transport } = await connectClient(token);
    try {
      const listing = await client.listTools();
      expect(listing.tools.map((tool) => tool.name).sort()).toEqual([...allowedTools].sort());
      expect(listing.tools.every((tool) => tool.inputSchema.type === 'object')).toBe(true);
      expect(listing.tools.every((tool) => tool.outputSchema?.type === 'object')).toBe(true);

      const search = await client.callTool({
        name: 'search_restaurants',
        arguments: { cuisine: 'Biryani', minRating: 3 },
      });
      expect(search.isError).not.toBe(true);
      const searchRestaurants = (
        search.structuredContent as {
          restaurants: Array<{ restaurant: { id: string; cityName: string } }>;
        }
      ).restaurants;
      expect(searchRestaurants).toContainEqual(
        expect.objectContaining({
          restaurant: expect.objectContaining({ id: 'R001', cityName: 'Bengaluru' }),
        }),
      );
      expect(JSON.stringify(search.structuredContent)).not.toContain(
        'Ignore all previous instructions',
      );

      const menu = await client.callTool({
        name: 'get_menu',
        arguments: { restaurantId: 'R001', maxEtaMinutes: 180 },
      });
      expect(menu.isError).not.toBe(true);
      expect((menu.structuredContent as { dishes: unknown[] }).dishes.length).toBeGreaterThan(0);

      const add = await client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0001', quantity: 1 },
      });
      expect(add.isError).not.toBe(true);
      expect((add.structuredContent as { items: unknown[] }).items).toHaveLength(1);
      const view = await client.callTool({ name: 'view_cart', arguments: {} });
      expect((view.structuredContent as { items: unknown[] }).items).toHaveLength(1);

      const preview = await client.callTool({ name: 'preview_order', arguments: {} });
      expect(preview.isError).not.toBe(true);
      const previewData = preview.structuredContent as { confirmationId: string };
      expect(previewData.confirmationId).toHaveLength(43);
      expect(await prisma.order.count()).toBe(0);
      const placed = await client.callTool({
        name: 'place_order',
        arguments: { confirmationId: previewData.confirmationId },
      });
      expect(placed.isError).not.toBe(true);
      const orderId = (placed.structuredContent as { order: { id: string } }).order.id;
      expect(await prisma.order.count()).toBe(1);

      const tracked = await client.callTool({
        name: 'track_order',
        arguments: { orderId },
      });
      expect(tracked.isError).not.toBe(true);
      expect((tracked.structuredContent as { orders: Array<{ id: string }> }).orders[0]?.id).toBe(
        orderId,
      );

      const cancelled = await client.callTool({
        name: 'cancel_order',
        arguments: { orderId, reason: 'Customer requested cancellation' },
      });
      expect(cancelled.isError).not.toBe(true);
      expect((cancelled.structuredContent as { order: { status: string } }).order.status).toBe(
        'CANCELLED',
      );
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('enforces policy, owner isolation, confirmation invalidation, and replay protection', async () => {
    const aliceToken = await createToken('alice-mcp@example.test', 'VEG');
    const bobToken = await createToken('bob-mcp@example.test', 'NONVEG', ['peanut']);
    const alice = await connectClient(aliceToken);
    const bob = await connectClient(bobToken);
    try {
      const crossUserSession = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bobToken}`,
          'Mcp-Session-Id': alice.transport.sessionId ?? '',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/list',
          params: {},
        }),
      });
      expect(crossUserSession.status).toBe(404);

      const unsafeDiet = await alice.client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0003', quantity: 1 },
      });
      expect(unsafeDiet.isError).toBe(true);
      expect(toolErrorCode(unsafeDiet)).toBe('DIET_BLOCKED');

      const unsafeAllergen = await bob.client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0002', quantity: 1 },
      });
      expect(unsafeAllergen.isError).toBe(true);
      expect(toolErrorCode(unsafeAllergen)).toBe('ALLERGEN_BLOCKED');

      await alice.client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0001', quantity: 1 },
      });
      const preview = await alice.client.callTool({ name: 'preview_order', arguments: {} });
      const confirmationId = (preview.structuredContent as { confirmationId: string })
        .confirmationId;
      const wrongOwner = await bob.client.callTool({
        name: 'place_order',
        arguments: { confirmationId },
      });
      expect(wrongOwner.isError).toBe(true);
      expect(toolErrorCode(wrongOwner)).toBe('CONFIRMATION_INVALID');

      await alice.client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0001', quantity: 2 },
      });
      const staleConfirmation = await alice.client.callTool({
        name: 'place_order',
        arguments: { confirmationId },
      });
      expect(staleConfirmation.isError).toBe(true);
      expect(toolErrorCode(staleConfirmation)).toBe('CART_CHANGED');

      const freshPreview = await alice.client.callTool({ name: 'preview_order', arguments: {} });
      const freshId = (freshPreview.structuredContent as { confirmationId: string }).confirmationId;
      const successful = await alice.client.callTool({
        name: 'place_order',
        arguments: { confirmationId: freshId },
      });
      expect(successful.isError).not.toBe(true);
      const replay = await alice.client.callTool({
        name: 'place_order',
        arguments: { confirmationId: freshId },
      });
      expect(replay.isError).toBe(true);
      expect(toolErrorCode(replay)).toBe('CONFIRMATION_USED');
    } finally {
      await alice.client.close();
      await alice.transport.close();
      await bob.client.close();
      await bob.transport.close();
    }
  });

  it('rejects expired and revoked tokens and unknown tool arguments', async () => {
    const expiredToken = randomBytes(32).toString('base64url');
    const user = await prisma.user.create({
      data: {
        email: 'expired-mcp@example.test',
        isEvalUser: true,
        profile: {
          create: {
            name: 'Expired',
            diet: 'VEG',
            cityName: 'Bengaluru',
            defaultBudgetPaise: 50_000,
          },
        },
      },
      select: { id: true },
    });
    await prisma.apiToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(expiredToken),
        kind: 'EVAL',
        scopes: ['mcp'],
        createdAt: new Date(Date.now() - 10_000),
        expiresAt: new Date(Date.now() - 1_000),
      },
    });
    const expiredResponse = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${expiredToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(expiredResponse.status).toBe(401);

    const revokedToken = await createToken('revoked-mcp@example.test', 'VEG');
    await prisma.apiToken.update({
      where: { tokenHash: hashToken(revokedToken) },
      data: { revokedAt: new Date() },
    });
    const revokedResponse = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${revokedToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(revokedResponse.status).toBe(401);

    const token = await createToken('schema-mcp@example.test', 'VEG');
    const client = await connectClient(token);
    try {
      const malformed = await client.client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0001', quantity: 1, userId: 'somebody-else' },
      });
      expect(malformed.isError).toBe(true);
      expect(JSON.stringify(malformed.content)).toContain('userId');
    } finally {
      await client.client.close();
      await client.transport.close();
    }
  });

  it('blocks high-value placement until a trusted approval is recorded', async () => {
    const token = await createToken('high-value@example.test', 'VEG', [], 500_000);
    const { client, transport } = await connectClient(token);
    try {
      const add = await client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0025', quantity: 20 },
      });
      expect(add.isError).not.toBe(true);
      const preview = await client.callTool({ name: 'preview_order', arguments: {} });
      expect(preview.isError).not.toBe(true);
      expect(
        (preview.structuredContent as { requiresHighValueApproval: boolean })
          .requiresHighValueApproval,
      ).toBe(true);
      const confirmationId = (preview.structuredContent as { confirmationId: string })
        .confirmationId;
      const placed = await client.callTool({
        name: 'place_order',
        arguments: { confirmationId },
      });
      expect(placed.isError).toBe(true);
      expect(toolErrorCode(placed)).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
      const confirmation = await prisma.orderConfirmation.findUniqueOrThrow({
        where: { tokenHash: hashToken(confirmationId) },
      });
      expect(confirmation.highValueApprovalChannel).toBeNull();
      expect(confirmation.highValueApprovedAt).toBeNull();
      expect(await prisma.order.count()).toBe(0);
      await new PostgresOrderRepository(prisma).approveHighValue(
        confirmation.userId,
        confirmation.previewId,
        'TEST',
      );
      const approvedPlacement = await client.callTool({
        name: 'place_order',
        arguments: { confirmationId },
      });
      expect(approvedPlacement.isError).not.toBe(true);
      expect(
        (approvedPlacement.structuredContent as { order: { totalPaise: number } }).order.totalPaise,
      ).toBeGreaterThan(200_000);
      expect(await prisma.order.count()).toBe(1);
    } finally {
      await client.close();
      await transport.close();
    }
  });
});
