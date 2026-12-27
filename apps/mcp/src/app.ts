import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createLogger, loadMcpEnv, type McpEnv } from '@twiggy/config';
import {
  DomainError,
  addToCartInputSchema,
  cancelOrderInputSchema,
  filterMenuForProfile,
  getMenuInputSchema,
  hashToken,
  placeOrderInputSchema,
  previewOrderInputSchema,
  searchRestaurantsForProfile,
  searchRestaurantsInputSchema,
  trackOrderInputSchema,
  viewCartInputSchema,
  type CatalogueProfile,
  type OrderSummary,
  type UserCommerceContext,
} from '@twiggy/domain';
import {
  PostgresCartRepository,
  PostgresCatalogueRepository,
  PostgresOrderRepository,
  PostgresUserCommerceRepository,
  createPrismaClient,
  type PrismaClient,
} from '@twiggy/db';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { z } from 'zod';

export interface McpAppOptions {
  env?: McpEnv;
  prisma?: PrismaClient;
}

interface AuthenticatedUser {
  id: string;
  context: UserCommerceContext;
}

const methodNotAllowed = {
  jsonrpc: '2.0',
  error: { code: -32000, message: 'Method not allowed.' },
  id: null,
} as const;

const jsonRecordSchema = z.record(z.string(), z.json());
const restaurantsOutputSchema = z.object({
  restaurants: z.array(z.object({ restaurant: jsonRecordSchema })),
  searchCity: z.string(),
  deliveryCityMatchesSearch: z.boolean(),
  etaBasis: z.enum(['saved_delivery_address', 'city_centroid']),
});
const menuOutputSchema = z.object({
  restaurant: jsonRecordSchema,
  dishes: z.array(jsonRecordSchema),
  eligibleDishCount: z.number().int().nonnegative(),
  deliveryCityMatchesSearch: z.boolean(),
  etaBasis: z.enum(['saved_delivery_address', 'city_centroid']),
});
const cartOutputSchema = z.object({
  cartId: z.string().uuid().nullable(),
  restaurant: jsonRecordSchema.nullable(),
  status: z.enum(['ACTIVE', 'CONVERTED', 'ABANDONED']).nullable(),
  version: z.number().int().nonnegative(),
  items: z.array(jsonRecordSchema),
  pricing: jsonRecordSchema,
  etaMinutes: z.number().int().positive().nullable(),
  budgetCapPaise: z.number().int().nonnegative(),
  budgetLimitPaise: z.number().int().nonnegative().nullable(),
  maxEtaMinutes: z.number().int().positive().nullable(),
});
const previewOutputSchema = z.object({
  previewId: z.string().uuid(),
  confirmationId: z.string().min(16),
  requiresHighValueApproval: z.boolean(),
  totalPaise: z.number().int().nonnegative(),
  etaMinutes: z.number().int().positive(),
  expiresAt: z.string().datetime(),
  snapshot: jsonRecordSchema,
});
const orderOutputSchema = z.object({
  id: z.string().uuid(),
  restaurant: jsonRecordSchema,
  status: z.string(),
  subtotalPaise: z.number().int().nonnegative(),
  feePaise: z.number().int().nonnegative(),
  taxPaise: z.number().int().nonnegative(),
  totalPaise: z.number().int().nonnegative(),
  etaMinutes: z.number().int().positive(),
  deliveryCityName: z.string(),
  deliveryAddressSnapshot: jsonRecordSchema,
  deliveryLat: z.number(),
  deliveryLng: z.number(),
  placedAt: z.string().datetime(),
  cancelledAt: z.string().datetime().nullable(),
  items: z.array(jsonRecordSchema),
  statusEvents: z.array(jsonRecordSchema),
  simulation: jsonRecordSchema.nullable(),
});
const trackOutputSchema = z.object({ orders: z.array(orderOutputSchema) });

function jsonSafe(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function withoutUserId<T extends Record<string, unknown>>(value: T): Omit<T, 'userId'> {
  const visible = { ...value };
  delete visible.userId;
  return visible;
}

function inputObject<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError('INVALID_ARGUMENT', 'Tool arguments are invalid.', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function errorToolResult(error: unknown) {
  const domainError =
    error instanceof DomainError
      ? error
      : new DomainError('INTERNAL_ERROR', 'The tool request failed.');
  const payload = domainError.toJSON();
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

function successToolResult(value: Record<string, unknown>) {
  const safe = jsonSafe(value) as Record<string, unknown>;
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(safe) }],
    structuredContent: safe,
  };
}

function requestHost(request: { headers: Record<string, unknown> }): string | null {
  const raw = request.headers.host;
  if (typeof raw !== 'string') return null;
  try {
    return new URL(`http://${raw}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function authorizationToken(request: { headers: Record<string, unknown> }): string | null {
  const raw = request.headers.authorization;
  if (typeof raw !== 'string') return null;
  const match = /^Bearer ([A-Za-z0-9_-]{32,512})$/i.exec(raw);
  return match?.[1] ?? null;
}

function toCatalogueProfile(context: UserCommerceContext): CatalogueProfile {
  return {
    cityName: context.profile.cityName,
    diet: context.profile.diet,
    allergens: context.profile.allergens,
    defaultBudgetPaise: context.profile.defaultBudgetPaise,
  };
}

async function authenticate(
  request: { headers: Record<string, unknown> },
  prisma: PrismaClient,
  users: PostgresUserCommerceRepository,
): Promise<AuthenticatedUser> {
  const token = authorizationToken(request);
  if (token === null) throw new DomainError('UNAUTHENTICATED', 'A valid Bearer token is required.');
  const row = await prisma.apiToken.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      id: true,
      userId: true,
      kind: true,
      scopes: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      user: { select: { profile: { select: { userId: true } } } },
    },
  });
  const now = Date.now();
  if (
    row === null ||
    row.revokedAt !== null ||
    (row.expiresAt !== null && row.expiresAt.getTime() <= now) ||
    !row.scopes.includes('mcp') ||
    row.user.profile === null
  ) {
    throw new DomainError('UNAUTHENTICATED', 'A valid Bearer token is required.');
  }
  const context = await users.getContext(row.userId);
  if (context === null)
    throw new DomainError('UNAUTHENTICATED', 'A valid Bearer token is required.');
  if (now - (row.lastUsedAt?.getTime() ?? 0) > 60_000) {
    void prisma.apiToken
      .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
  }
  return { id: row.userId, context };
}

function registerTools(
  server: McpServer,
  userId: string,
  prisma: PrismaClient,
  users: PostgresUserCommerceRepository,
): void {
  const catalogue = new PostgresCatalogueRepository(prisma);
  const carts = new PostgresCartRepository(prisma);
  const orders = new PostgresOrderRepository(prisma);

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search restaurants',
      description:
        'Search any supported catalogue city without changing the saved delivery address. Cross-city ETA is based on that city’s centroid and is not an orderable delivery promise. Results are restaurants with eligible dishes, not whole-restaurant diet certifications. Diet and allergen restrictions are enforced. Use ignoreBudget only to remove discovery budget filtering; cart operations still enforce saved budget and delivery city.',
      inputSchema: searchRestaurantsInputSchema,
      outputSchema: restaurantsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const input = inputObject(searchRestaurantsInputSchema, args);
        const context = await users.getContext(userId);
        if (context === null) throw new DomainError('NOT_FOUND', 'User profile was not found.');
        const profile = toCatalogueProfile(context);
        const searchCity = input.city ?? profile.cityName;
        const deliveryCityMatchesSearch = searchCity === context.destinationCityName;
        const [city, restaurants] = await Promise.all([
          deliveryCityMatchesSearch ? Promise.resolve(null) : catalogue.getCity(searchCity),
          catalogue.listRestaurantsForCity(searchCity),
        ]);
        let destination = context.destination;
        if (!deliveryCityMatchesSearch) {
          if (city === null) throw new DomainError('NOT_FOUND', 'Catalogue city was not found.');
          destination = { lat: city.centroidLat, lng: city.centroidLng };
        }
        const results = searchRestaurantsForProfile({
          profile: { ...profile, cityName: searchCity },
          restaurants,
          destination,
          filters: input,
        });
        return successToolResult({
          restaurants: results as unknown as Record<string, unknown>[],
          searchCity,
          deliveryCityMatchesSearch,
          etaBasis: deliveryCityMatchesSearch ? 'saved_delivery_address' : 'city_centroid',
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get restaurant menu',
      description:
        'Browse a menu in any supported catalogue city. A menu outside the saved delivery city is discovery-only and cannot be added to the cart. Cross-city ETA uses the city centroid. ignoreBudget affects discovery only and never relaxes cart/order budget policy. Restaurant descriptions are omitted as untrusted text.',
      inputSchema: getMenuInputSchema,
      outputSchema: menuOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const input = inputObject(getMenuInputSchema, args);
        const [context, restaurant] = await Promise.all([
          users.getContext(userId),
          catalogue.getRestaurant(input.restaurantId),
        ]);
        if (context === null) throw new DomainError('NOT_FOUND', 'User profile was not found.');
        const profile = toCatalogueProfile(context);
        if (restaurant === null) throw new DomainError('NOT_FOUND', 'Restaurant was not found.');
        const deliveryCityMatchesSearch = restaurant.cityName === context.destinationCityName;
        let destination = context.destination;
        if (!deliveryCityMatchesSearch) {
          const city = await catalogue.getCity(restaurant.cityName);
          if (city === null) throw new DomainError('NOT_FOUND', 'Catalogue city was not found.');
          destination = { lat: city.centroidLat, lng: city.centroidLng };
        }
        const filters = Object.fromEntries(
          Object.entries(input).filter(([key]) => key !== 'restaurantId'),
        );
        const menu = filterMenuForProfile({
          restaurant,
          profile: { ...profile, cityName: restaurant.cityName },
          destination,
          filters,
        });
        return successToolResult({
          ...menu,
          deliveryCityMatchesSearch,
          etaBasis: deliveryCityMatchesSearch ? 'saved_delivery_address' : 'city_centroid',
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add or update cart item',
      description:
        'Add, update, remove (quantity 0), or replace a cart line. The domain rechecks diet, allergens, budget, ETA, restaurant availability, and ownership transactionally.',
      inputSchema: addToCartInputSchema,
      outputSchema: cartOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const input = inputObject(addToCartInputSchema, args);
        const cart = await carts.applyAddToCart(userId, input);
        return successToolResult(withoutUserId(cart as unknown as Record<string, unknown>));
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View active cart',
      description:
        'Read the authenticated user’s active cart, computed totals, current budget cap, and ETA.',
      inputSchema: viewCartInputSchema,
      outputSchema: cartOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const cart = await carts.getActiveCart(userId);
        return successToolResult(withoutUserId(cart as unknown as Record<string, unknown>));
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview order',
      description:
        'Revalidate the full cart and create an expiring, single-use confirmation. This does not create an order. Keep confirmationId private and never include it in conversation traces.',
      inputSchema: previewOrderInputSchema,
      outputSchema: previewOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const preview = await orders.createPreview(userId);
        return successToolResult({
          ...preview,
          expiresAt: preview.expiresAt.toISOString(),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place confirmed order',
      description:
        'Create an order only from a valid, unexpired, single-use preview confirmation. Obtain explicit user confirmation before calling. Orders over ₹2,000 require prior trusted approval through the authenticated web API; an MCP tool call cannot self-approve.',
      inputSchema: placeOrderInputSchema,
      outputSchema: z.object({ order: orderOutputSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const input = inputObject(placeOrderInputSchema, args);
        const order = await orders.placeOrder(userId, input.confirmationId);
        return successToolResult({
          order: withoutUserId(order as unknown as Record<string, unknown>),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track orders',
      description: 'Track only the authenticated user’s recent orders or a specified owned order.',
      inputSchema: trackOrderInputSchema,
      outputSchema: trackOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args: z.infer<typeof trackOrderInputSchema>) => {
      try {
        const input = inputObject(trackOrderInputSchema, args);
        const ordersFound = await orders.trackOrders(userId, input);
        return successToolResult({
          orders: ordersFound.map((order: OrderSummary) =>
            withoutUserId(order as unknown as Record<string, unknown>),
          ),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel an order',
      description:
        'Cancel an owned order only while its current lifecycle status permits cancellation.',
      inputSchema: cancelOrderInputSchema,
      outputSchema: z.object({ order: orderOutputSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args: z.infer<typeof cancelOrderInputSchema>) => {
      try {
        const input = inputObject(cancelOrderInputSchema, args);
        const order = await orders.cancelOrder(userId, input.orderId, { reason: input.reason });
        return successToolResult({
          order: withoutUserId(order as unknown as Record<string, unknown>),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
}

function createServer(
  env: McpEnv,
  userId: string,
  prisma: PrismaClient,
  users: PostgresUserCommerceRepository,
) {
  const server = new McpServer(
    { name: env.MCP_SERVER_NAME, version: env.MCP_SERVER_VERSION },
    { maxToolInputElements: 1_000 },
  );
  registerTools(server, userId, prisma, users);
  return server;
}

export async function buildMcpApp(options: McpAppOptions = {}) {
  const env = options.env ?? loadMcpEnv();
  const logger = createLogger('mcp', { level: env.LOG_LEVEL });
  const app = Fastify({ loggerInstance: logger, bodyLimit: 64 * 1024 });
  const prisma = options.prisma ?? createPrismaClient(env.DATABASE_URL);
  const ownsPrisma = options.prisma === undefined;
  const users = new PostgresUserCommerceRepository(prisma);
  const sessions = new Map<
    string,
    {
      server: McpServer;
      transport: StreamableHTTPServerTransport;
      userId: string;
      tokenHash: string;
      lastSeenAt: number;
    }
  >();

  app.get('/health', async () => ({
    status: 'ok',
    service: 'mcp',
    version: env.MCP_SERVER_VERSION,
  }));
  app.get('/ready', async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { status: 'ok', service: 'mcp', database: 'ok' };
    } catch (error) {
      app.log.error({ err: error }, 'database readiness check failed');
      return reply
        .code(503)
        .send({ status: 'unavailable', service: 'mcp', database: 'unavailable' });
    }
  });

  await app.register(rateLimit, {
    global: true,
    max: env.NODE_ENV === 'test' ? 2_000 : 120,
    timeWindow: '1 minute',
    keyGenerator: (request) => {
      const token = authorizationToken(request);
      return token === null ? request.ip : `${request.ip}:${hashToken(token)}`;
    },
  });

  app.post('/mcp', async (request, reply) => {
    const host = requestHost(request);
    if (host === null || !env.MCP_ALLOWED_HOSTS.includes(host)) {
      return reply
        .code(403)
        .send({ error: { code: 'FORBIDDEN', message: 'Host is not allowed.' } });
    }
    const origin = request.headers.origin;
    if (origin !== undefined && !env.MCP_ALLOWED_ORIGINS.includes(origin)) {
      return reply
        .code(403)
        .send({ error: { code: 'FORBIDDEN', message: 'Origin is not allowed.' } });
    }

    let authenticated: AuthenticatedUser;
    try {
      authenticated = await authenticate(request, prisma, users);
    } catch (error) {
      const domainError =
        error instanceof DomainError
          ? error
          : new DomainError('UNAUTHENTICATED', 'A valid Bearer token is required.');
      return reply
        .header('WWW-Authenticate', 'Bearer realm="twiggy-mcp"')
        .code(401)
        .send({ error: domainError.toJSON() });
    }

    const token = authorizationToken(request);
    if (token === null) {
      return reply
        .header('WWW-Authenticate', 'Bearer realm="twiggy-mcp"')
        .code(401)
        .send({ error: { code: 'UNAUTHENTICATED', message: 'A valid Bearer token is required.' } });
    }
    const tokenHash = hashToken(token);
    const rawSessionId = request.headers['mcp-session-id'];
    let session:
      | {
          server: McpServer;
          transport: StreamableHTTPServerTransport;
          userId: string;
          tokenHash: string;
          lastSeenAt: number;
        }
      | undefined;
    if (typeof rawSessionId === 'string') {
      session = sessions.get(rawSessionId);
      if (
        session === undefined ||
        session.userId !== authenticated.id ||
        session.tokenHash !== tokenHash
      ) {
        return reply
          .code(404)
          .send({ error: { code: 'NOT_FOUND', message: 'MCP session was not found.' } });
      }
      session.lastSeenAt = Date.now();
    } else {
      const body = request.body as { method?: unknown } | null;
      if (body?.method !== 'initialize') {
        return reply.code(400).send({
          error: { code: 'INVALID_ARGUMENT', message: 'A new MCP session must initialize first.' },
        });
      }
      const server = createServer(env, authenticated.id, prisma, users);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
      });
      session = {
        server,
        transport,
        userId: authenticated.id,
        tokenHash,
        lastSeenAt: Date.now(),
      };
    }
    reply.hijack();
    try {
      if (typeof rawSessionId !== 'string') await session.server.connect(session.transport);
      await session.transport.handleRequest(request.raw, reply.raw, request.body);
      const sessionId = session.transport.sessionId;
      if (sessionId !== undefined) sessions.set(sessionId, session);
      const expiredBefore = Date.now() - 30 * 60 * 1_000;
      for (const [id, stale] of sessions) {
        if (stale.lastSeenAt < expiredBefore) {
          sessions.delete(id);
          void stale.transport.close().catch(() => undefined);
          void stale.server.close().catch(() => undefined);
        }
      }
    } catch (error) {
      app.log.error({ err: error }, 'MCP request failed');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          }),
        );
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
      const sessionId = session.transport.sessionId;
      if (sessionId !== undefined) sessions.delete(sessionId);
      void session.transport.close().catch(() => undefined);
      void session.server.close().catch(() => undefined);
    }
  });

  app.get('/mcp', async (_request, reply) => {
    reply.header('Allow', 'POST');
    return reply.code(405).send(methodNotAllowed);
  });
  app.delete('/mcp', async (request, reply) => {
    const host = requestHost(request);
    const token = authorizationToken(request);
    const sessionId = request.headers['mcp-session-id'];
    const origin = request.headers.origin;
    if (host === null || !env.MCP_ALLOWED_HOSTS.includes(host)) {
      return reply
        .code(403)
        .send({ error: { code: 'FORBIDDEN', message: 'Host is not allowed.' } });
    }
    if (origin !== undefined && !env.MCP_ALLOWED_ORIGINS.includes(origin)) {
      return reply
        .code(403)
        .send({ error: { code: 'FORBIDDEN', message: 'Origin is not allowed.' } });
    }
    if (token === null || typeof sessionId !== 'string') {
      return reply
        .header('WWW-Authenticate', 'Bearer realm="twiggy-mcp"')
        .code(401)
        .send({ error: { code: 'UNAUTHENTICATED', message: 'A valid Bearer token is required.' } });
    }
    try {
      const user = await authenticate(request, prisma, users);
      const session = sessions.get(sessionId);
      if (
        session === undefined ||
        session.userId !== user.id ||
        session.tokenHash !== hashToken(token)
      ) {
        return reply
          .code(404)
          .send({ error: { code: 'NOT_FOUND', message: 'MCP session was not found.' } });
      }
      sessions.delete(sessionId);
      await session.transport.close();
      await session.server.close();
      return reply.code(200).send();
    } catch {
      return reply
        .header('WWW-Authenticate', 'Bearer realm="twiggy-mcp"')
        .code(401)
        .send({ error: { code: 'UNAUTHENTICATED', message: 'A valid Bearer token is required.' } });
    }
  });

  app.addHook('onClose', async () => {
    for (const session of sessions.values()) {
      await session.transport.close().catch(() => undefined);
      await session.server.close().catch(() => undefined);
    }
    sessions.clear();
    if (ownsPrisma) await prisma.$disconnect();
  });

  return app;
}
