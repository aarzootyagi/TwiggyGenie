import { createLogger, loadApiEnv, type ApiEnv } from '@twiggy/config';
import {
  DomainError,
  addToCartInputSchema,
  evalTokenRequestSchema,
  normalizeDiet,
  normalizeProfileAllergens,
  searchRestaurantsForProfile,
  filterMenuForProfile,
  type CanonicalAllergen,
  type ProfileDiet,
} from '@twiggy/domain';
import {
  PostgresCartRepository,
  PostgresCatalogueRepository,
  PostgresOrderRepository,
  PostgresUserCommerceRepository,
  Prisma,
  createPrismaClient,
  type PrismaClient,
} from '@twiggy/db';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  BRIDGE_TOKEN_TTL_MS,
  EVAL_TOKEN_TTL_MS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  generateOpaqueSecret,
  hashPassword,
  secretHash,
  syntheticEvalEmail,
  verifyPassword,
} from './auth.js';
import { bumpProfileVersion, createUserWithProfile } from './accounts.js';

const toDbDiet = {
  VEG: 'VEG',
  JAIN: 'JAIN',
  EGGETARIAN: 'EGGETARIAN',
  NONVEG: 'NONVEG',
} as const;

const toDbAllergen = {
  dairy: 'DAIRY',
  egg: 'EGG',
  gluten: 'GLUTEN',
  peanut: 'PEANUT',
  shellfish: 'SHELLFISH',
  soy: 'SOY',
  tree_nut: 'TREE_NUT',
} as const;

const signupSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(12).max(128),
    name: z.string().trim().min(1).max(100),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
    allergens: z.array(z.string().min(1).max(64)).max(20).default([]),
    city: z.enum(['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']),
    budget: z.number().int().min(1).max(10_000_000).default(500),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

const profilePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    phone: z.string().trim().min(3).max(32).nullable().optional(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
    allergens: z.array(z.string().min(1).max(64)).max(20).optional(),
    city: z.enum(['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']).optional(),
    budget: z.number().int().min(1).max(10_000_000).optional(),
    maxSpiceLevel: z.number().int().min(0).max(5).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one profile field is required.');

function coordinatesProvidedTogether(value: { lat?: number | null; lng?: number | null }): boolean {
  const latProvided = value.lat !== undefined;
  const lngProvided = value.lng !== undefined;
  return (
    latProvided === lngProvided && (!latProvided || (value.lat === null) === (value.lng === null))
  );
}

const addressFieldsSchema = z
  .object({
    label: z.string().trim().min(1).max(64),
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().max(200).nullable().optional(),
    cityName: z.enum(['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']),
    pincode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9 -]{3,12}$/),
    lat: z.number().min(-90).max(90).nullable().optional(),
    lng: z.number().min(-180).max(180).nullable().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict();

const addressSchema = addressFieldsSchema
  .extend({ isDefault: z.boolean().default(false) })
  .refine(coordinatesProvidedTogether, 'lat and lng must be provided together.');

const querySchema = z
  .object({
    query: z.string().min(1).max(100).optional(),
    ignoreBudget: z.preprocess((value) => {
      if (value === undefined || typeof value === 'boolean') return value;
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    }, z.boolean().optional()),
    cuisine: z
      .enum([
        'Biryani',
        'Chinese',
        'Desserts',
        'Healthy',
        'North Indian',
        'Seafood',
        'South Indian',
        'Street Food',
      ])
      .optional(),
    city: z.enum(['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    maxDishPriceRupees: z.coerce.number().int().positive().optional(),
    maxBudgetRupees: z.coerce.number().int().positive().optional(),
    maxEtaMinutes: z.coerce.number().int().min(1).max(180).optional(),
    minSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    maxSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    limit: z.coerce.number().int().min(1).max(20).optional(),
  })
  .strict();

const tokenNameSchema = z.object({ name: z.string().trim().min(1).max(64) }).strict();
const conversationCreateSchema = z
  .object({ title: z.string().trim().max(200).optional() })
  .strict();
const messageSchema = z
  .object({
    role: z.enum(['USER', 'ASSISTANT', 'TOOL']),
    content: z.string().min(1).max(20_000),
    provider: z.string().max(100).optional(),
    model: z.string().max(100).optional(),
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
  })
  .strict();

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new DomainError('INVALID_ARGUMENT', 'Request body is invalid.', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function parseParams<T>(schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    throw new DomainError('INVALID_ARGUMENT', 'Request path is invalid.');
  }
  return parsed.data;
}

function parseQuery<T>(schema: z.ZodType<T>, query: unknown): T {
  const parsed = schema.safeParse(query);
  if (!parsed.success) {
    throw new DomainError('INVALID_ARGUMENT', 'Query parameters are invalid.', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function requireAuth(request: FastifyRequest) {
  if (request.authUser === null) {
    throw new DomainError('UNAUTHENTICATED', 'Authentication is required.');
  }
  return request.authUser;
}

function cleanEmail(email: string): string {
  return email.trim().toLowerCase();
}

function mapDiet(value: string): ProfileDiet {
  return normalizeDiet(value);
}

function mapAllergens(values: readonly string[]): CanonicalAllergen[] {
  return normalizeProfileAllergens(values);
}

function isPrismaUniqueError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function enforceMutationOrigin(request: FastifyRequest, env: ApiEnv): void {
  const method = request.method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return;
  }
  if (request.url.startsWith('/api/eval/token')) return;
  const origin = request.headers.origin;
  if (origin !== env.WEB_ORIGIN) {
    throw new DomainError('FORBIDDEN', 'Request origin is not allowed.');
  }
}

async function authenticateSession(request: FastifyRequest, prisma: PrismaClient): Promise<void> {
  const rawToken = request.cookies?.[SESSION_COOKIE_NAME];
  if (rawToken === undefined) {
    request.authUser = null;
    return;
  }
  const session = await prisma.session.findUnique({
    where: { tokenHash: secretHash(rawToken) },
    include: { user: { include: { profile: true } } },
  });
  if (
    session === null ||
    session.revokedAt !== null ||
    session.expiresAt.getTime() <= Date.now() ||
    session.user.profile === null
  ) {
    request.authUser = null;
    return;
  }
  request.authUser = {
    id: session.user.id,
    email: session.user.email,
    isEvalUser: session.user.isEvalUser,
    profile: {
      name: session.user.profile.name,
      diet: mapDiet(session.user.profile.diet),
      allergens: mapAllergens(session.user.profile.allergens.map((value) => value.toLowerCase())),
      cityName: session.user.profile.cityName,
      defaultBudgetPaise: session.user.profile.defaultBudgetPaise,
      maxSpiceLevel: session.user.profile.maxSpiceLevel,
      version: session.user.profile.version,
    },
  };
  if (Date.now() - (session.lastUsedAt?.getTime() ?? 0) > 60_000) {
    void prisma.session
      .update({
        where: { id: session.id },
        data: { lastUsedAt: new Date() },
      })
      .catch((error: unknown) =>
        request.log.warn({ err: error }, 'session last-used update failed'),
      );
  }
}

async function issueSession(
  reply: FastifyReply,
  prisma: PrismaClient,
  userId: string,
  env: ApiEnv,
): Promise<void> {
  const token = generateOpaqueSecret();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await prisma.session.create({
    data: { userId, tokenHash: secretHash(token), expiresAt, createdAt: now },
  });
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

async function createApiToken(
  prisma: PrismaClient,
  userId: string,
  kind: 'PERSONAL' | 'CHAT_BRIDGE' | 'EVAL',
  ttlMs: number | null,
): Promise<{ token: string; expiresAt: Date | null; id: string }> {
  const token = generateOpaqueSecret(
    kind === 'PERSONAL' ? 'tg_personal_' : kind === 'EVAL' ? 'tg_eval_' : 'tg_bridge_',
  );
  const now = new Date();
  const expiresAt = ttlMs === null ? null : new Date(now.getTime() + ttlMs);
  const row = await prisma.apiToken.create({
    data: {
      userId,
      tokenHash: secretHash(token),
      kind,
      scopes: ['mcp'],
      expiresAt,
      createdAt: now,
    },
    select: { id: true },
  });
  return { token, expiresAt, id: row.id };
}

function accountProfilePayload(user: FastifyRequest['authUser']) {
  if (user === null) return null;
  return {
    userId: user.id,
    name: user.profile.name,
    email: user.email,
    diet: user.profile.diet,
    allergens: user.profile.allergens,
    cityName: user.profile.cityName,
    defaultBudgetPaise: user.profile.defaultBudgetPaise,
    maxSpiceLevel: user.profile.maxSpiceLevel,
    version: user.profile.version,
  };
}

function createApiServer(env: ApiEnv) {
  const logger = createLogger('api', { level: env.LOG_LEVEL });
  return Fastify({
    loggerInstance: logger,
    bodyLimit: 64 * 1024,
    genReqId: () => generateOpaqueSecret('req_'),
  });
}

type ApiFastifyInstance = ReturnType<typeof createApiServer>;

async function registerRoutes(
  app: ApiFastifyInstance,
  env: ApiEnv,
  prisma: PrismaClient,
): Promise<void> {
  const catalogue = new PostgresCatalogueRepository(prisma);
  const users = new PostgresUserCommerceRepository(prisma);
  const carts = new PostgresCartRepository(prisma);
  const orders = new PostgresOrderRepository(prisma);
  const auth = async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticateSession(request, prisma);
    if (request.authUser === null) {
      return reply
        .code(401)
        .send({ error: { code: 'UNAUTHENTICATED', message: 'Authentication is required.' } });
    }
  };

  app.addHook('preHandler', async (request) => enforceMutationOrigin(request, env));

  app.post(
    '/api/auth/signup',
    {
      config: { rateLimit: { max: env.NODE_ENV === 'test' ? 2_000 : 8, timeWindow: '15 minutes' } },
    },
    async (request, reply) => {
      const body = parseBody(signupSchema, request.body);
      const allergens = mapAllergens(body.allergens);
      const diet = mapDiet(body.diet);
      try {
        const user = await createUserWithProfile(prisma, {
          email: cleanEmail(body.email),
          passwordHash: await hashPassword(body.password),
          isEvalUser: false,
          name: body.name,
          diet,
          allergens,
          cityName: body.city,
          defaultBudgetPaise: body.budget * 100,
        });
        await issueSession(reply, prisma, user.id, env);
        return reply.code(201).send({ userId: user.id });
      } catch (error) {
        if (isPrismaUniqueError(error)) {
          throw new DomainError('INVALID_ARGUMENT', 'An account with this email already exists.');
        }
        throw error;
      }
    },
  );

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: { max: env.NODE_ENV === 'test' ? 2_000 : 10, timeWindow: '15 minutes' },
      },
    },
    async (request, reply) => {
      const body = parseBody(loginSchema, request.body);
      const user = await prisma.user.findUnique({
        where: { email: cleanEmail(body.email) },
        select: { id: true, passwordHash: true, profile: true },
      });
      const passwordValid =
        user?.passwordHash === null || user === null
          ? (await hashPassword(body.password), false)
          : await verifyPassword(user.passwordHash, body.password);
      if (user === null || !passwordValid || user.profile === null) {
        throw new DomainError('UNAUTHENTICATED', 'Email or password is incorrect.');
      }
      await issueSession(reply, prisma, user.id, env);
      return { userId: user.id };
    },
  );

  app.post('/api/auth/logout', async (request, reply) => {
    const rawToken = request.cookies?.[SESSION_COOKIE_NAME];
    if (rawToken !== undefined) {
      await prisma.session.updateMany({
        where: { tokenHash: secretHash(rawToken), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    reply.clearCookie(SESSION_COOKIE_NAME, {
      path: '/',
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
    });
    return reply.code(204).send();
  });

  app.get('/api/me', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const context = await users.getContext(user.id);
    const addresses = await prisma.address.findMany({
      where: { userId: user.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return {
      profile: accountProfilePayload(user),
      destination: context?.destination ?? null,
      destinationCityName: context?.destinationCityName ?? null,
      addresses: addresses.map((address) => ({
        id: address.id,
        label: address.label,
        line1: address.line1,
        line2: address.line2,
        cityName: address.cityName,
        pincode: address.pincode,
        lat: address.lat === null ? null : Number(address.lat),
        lng: address.lng === null ? null : Number(address.lng),
        isDefault: address.isDefault,
      })),
    };
  });

  app.get('/api/me/profile', { preHandler: auth }, async (request) =>
    accountProfilePayload(requireAuth(request)),
  );

  app.patch('/api/me/profile', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const body = parseBody(profilePatchSchema, request.body);
    await prisma.$transaction(async (tx) => {
      await tx.userProfile.update({
        where: { userId: user.id },
        data: {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.phone === undefined ? {} : { phone: body.phone }),
          ...(body.diet === undefined ? {} : { diet: toDbDiet[mapDiet(body.diet)] }),
          ...(body.allergens === undefined
            ? {}
            : { allergens: mapAllergens(body.allergens).map((item) => toDbAllergen[item]) }),
          ...(body.city === undefined ? {} : { cityName: body.city }),
          ...(body.budget === undefined ? {} : { defaultBudgetPaise: body.budget * 100 }),
          ...(body.maxSpiceLevel === undefined ? {} : { maxSpiceLevel: body.maxSpiceLevel }),
        },
      });
      await bumpProfileVersion(tx, user.id);
    });
    const updated = await prisma.userProfile.findUniqueOrThrow({ where: { userId: user.id } });
    return {
      userId: updated.userId,
      name: updated.name,
      phone: updated.phone,
      diet: mapDiet(updated.diet),
      allergens: mapAllergens(updated.allergens.map((item) => item.toLowerCase())),
      cityName: updated.cityName,
      defaultBudgetPaise: updated.defaultBudgetPaise,
      maxSpiceLevel: updated.maxSpiceLevel,
      version: updated.version,
    };
  });

  app.get('/api/me/addresses', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const rows = await prisma.address.findMany({
      where: { userId: user.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return {
      addresses: rows.map((row) => ({
        ...row,
        lat: row.lat === null ? null : Number(row.lat),
        lng: row.lng === null ? null : Number(row.lng),
      })),
    };
  });

  app.post('/api/me/addresses', { preHandler: auth }, async (request, reply) => {
    const user = requireAuth(request);
    const body = parseBody(addressSchema, request.body);
    const row = await prisma.$transaction(async (tx) => {
      if (body.isDefault)
        await tx.address.updateMany({
          where: { userId: user.id, isDefault: true },
          data: { isDefault: false },
        });
      const created = await tx.address.create({
        data: {
          userId: user.id,
          label: body.label,
          line1: body.line1,
          line2: body.line2 ?? null,
          cityName: body.cityName,
          pincode: body.pincode,
          lat: body.lat ?? null,
          lng: body.lng ?? null,
          isDefault: body.isDefault,
        },
      });
      await bumpProfileVersion(tx, user.id);
      return created;
    });
    return reply.code(201).send({
      ...row,
      lat: row.lat === null ? null : Number(row.lat),
      lng: row.lng === null ? null : Number(row.lng),
    });
  });

  app.patch('/api/me/addresses/:addressId', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const { addressId } = parseParams(
      z.object({ addressId: z.string().uuid() }).strict(),
      request.params,
    );
    const body = parseBody(
      addressFieldsSchema
        .partial()
        .strict()
        .refine((value) => Object.keys(value).length > 0)
        .refine(coordinatesProvidedTogether, 'lat and lng must be provided together.'),
      request.body,
    );
    const row = await prisma.$transaction(async (tx) => {
      const existing = await tx.address.findFirst({
        where: { id: addressId, userId: user.id },
        select: { id: true },
      });
      if (existing === null) throw new DomainError('NOT_FOUND', 'Address was not found.');
      if (body.isDefault === true)
        await tx.address.updateMany({
          where: { userId: user.id, isDefault: true },
          data: { isDefault: false },
        });
      const updated = await tx.address.update({
        where: { id: addressId },
        data: {
          ...(body.label === undefined ? {} : { label: body.label }),
          ...(body.line1 === undefined ? {} : { line1: body.line1 }),
          ...(body.line2 === undefined ? {} : { line2: body.line2 }),
          ...(body.cityName === undefined ? {} : { cityName: body.cityName }),
          ...(body.pincode === undefined ? {} : { pincode: body.pincode }),
          ...(body.lat === undefined ? {} : { lat: body.lat }),
          ...(body.lng === undefined ? {} : { lng: body.lng }),
          ...(body.isDefault === undefined ? {} : { isDefault: body.isDefault }),
        },
      });
      await bumpProfileVersion(tx, user.id);
      return updated;
    });
    return {
      ...row,
      lat: row.lat === null ? null : Number(row.lat),
      lng: row.lng === null ? null : Number(row.lng),
    };
  });

  app.delete('/api/me/addresses/:addressId', { preHandler: auth }, async (request, reply) => {
    const user = requireAuth(request);
    const { addressId } = parseParams(
      z.object({ addressId: z.string().uuid() }).strict(),
      request.params,
    );
    await prisma.$transaction(async (tx) => {
      const result = await tx.address.deleteMany({ where: { id: addressId, userId: user.id } });
      if (result.count === 0) throw new DomainError('NOT_FOUND', 'Address was not found.');
      await bumpProfileVersion(tx, user.id);
    });
    return reply.code(204).send();
  });

  app.post('/api/auth/mcp-token', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const token = await createApiToken(prisma, user.id, 'CHAT_BRIDGE', BRIDGE_TOKEN_TTL_MS);
    return { token: token.token, expiresAt: token.expiresAt, scopes: ['mcp'] };
  });

  app.post('/api/me/mcp-tokens', { preHandler: auth }, async (request, reply) => {
    const user = requireAuth(request);
    const body = parseBody(tokenNameSchema, request.body);
    const token = await createApiToken(prisma, user.id, 'PERSONAL', null);
    await prisma.apiToken.update({
      where: { id: token.id },
      data: { scopes: ['mcp'], tokenName: body.name },
    });
    return reply.code(201).send({
      id: token.id,
      name: body.name,
      token: token.token,
      scopes: ['mcp'],
      expiresAt: null,
    });
  });

  app.get('/api/me/mcp-tokens', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const rows = await prisma.apiToken.findMany({
      where: { userId: user.id, kind: 'PERSONAL' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        tokenName: true,
        scopes: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
        lastUsedAt: true,
      },
    });
    return { tokens: rows };
  });

  app.delete('/api/me/mcp-tokens/:tokenId', { preHandler: auth }, async (request, reply) => {
    const user = requireAuth(request);
    const { tokenId } = parseParams(
      z.object({ tokenId: z.string().uuid() }).strict(),
      request.params,
    );
    const result = await prisma.apiToken.updateMany({
      where: { id: tokenId, userId: user.id, kind: 'PERSONAL', revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new DomainError('NOT_FOUND', 'Token was not found.');
    return reply.code(204).send();
  });

  app.post(
    '/api/eval/token',
    {
      config: {
        rateLimit: { max: env.NODE_ENV === 'test' ? 2_000 : 10, timeWindow: '15 minutes' },
      },
    },
    async (request, reply) => {
      if (!env.EVAL_MODE || env.EVAL_SECRET === undefined) {
        return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
      }
      const supplied = request.headers['x-eval-secret'];
      if (
        typeof supplied !== 'string' ||
        supplied.length !== env.EVAL_SECRET.length ||
        !constantTimeEqual(supplied, env.EVAL_SECRET)
      ) {
        throw new DomainError('UNAUTHENTICATED', 'Evaluation authentication failed.');
      }
      const body = parseBody(evalTokenRequestSchema, request.body);
      const user = await createUserWithProfile(prisma, {
        email: syntheticEvalEmail(),
        passwordHash: null,
        isEvalUser: true,
        name: 'Evaluation User',
        diet: mapDiet(body.diet),
        allergens: body.allergens,
        cityName: body.city,
        defaultBudgetPaise: (body.budget ?? 500) * 100,
      });
      const token = await createApiToken(prisma, user.id, 'EVAL', EVAL_TOKEN_TTL_MS);
      return reply.code(201).send({ token: token.token });
    },
  );

  app.get('/api/restaurants', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const filters = parseQuery(querySchema, request.query);
    const context = await users.getContext(user.id);
    if (context === null) throw new DomainError('NOT_FOUND', 'User profile was not found.');
    const searchCity = filters.city ?? context.profile.cityName;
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
    return {
      searchCity,
      deliveryCityMatchesSearch,
      etaBasis: deliveryCityMatchesSearch ? 'saved_delivery_address' : 'city_centroid',
      restaurants: searchRestaurantsForProfile({
        profile: {
          cityName: searchCity,
          diet: context.profile.diet,
          allergens: context.profile.allergens,
          defaultBudgetPaise: context.profile.defaultBudgetPaise,
        },
        restaurants,
        destination,
        filters,
      }),
    };
  });

  app.get('/api/restaurants/:restaurantId', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const { restaurantId } = parseParams(
      z.object({ restaurantId: z.string().regex(/^R\d{3}$/) }).strict(),
      request.params,
    );
    const [restaurant, context] = await Promise.all([
      catalogue.getRestaurant(restaurantId),
      users.getContext(user.id),
    ]);
    if (restaurant === null) throw new DomainError('NOT_FOUND', 'Restaurant was not found.');
    if (context === null) throw new DomainError('NOT_FOUND', 'User profile was not found.');
    const deliveryCityMatchesSearch = restaurant.cityName === context.destinationCityName;
    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        cityName: restaurant.cityName,
        cuisine: restaurant.cuisine,
        rating: restaurant.rating,
        isOpen: restaurant.isOpen,
        priceBand: restaurant.priceBand,
      },
      deliveryCityMatchesSearch,
    };
  });

  app.get('/api/restaurants/:restaurantId/menu', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const { restaurantId } = parseParams(
      z.object({ restaurantId: z.string().regex(/^R\d{3}$/) }).strict(),
      request.params,
    );
    const query = parseQuery(getMenuQuerySchema, request.query);
    const [restaurant, context] = await Promise.all([
      catalogue.getRestaurant(restaurantId),
      users.getContext(user.id),
    ]);
    if (restaurant === null) throw new DomainError('NOT_FOUND', 'Restaurant was not found.');
    if (context === null) throw new DomainError('NOT_FOUND', 'User profile was not found.');
    const deliveryCityMatchesSearch = restaurant.cityName === context.destinationCityName;
    let destination = context.destination;
    if (!deliveryCityMatchesSearch) {
      const city = await catalogue.getCity(restaurant.cityName);
      if (city === null) throw new DomainError('NOT_FOUND', 'Catalogue city was not found.');
      destination = { lat: city.centroidLat, lng: city.centroidLng };
    }
    const menu = filterMenuForProfile({
      restaurant,
      profile: {
        cityName: restaurant.cityName,
        diet: context.profile.diet,
        allergens: context.profile.allergens,
        defaultBudgetPaise: context.profile.defaultBudgetPaise,
      },
      destination,
      filters: query,
    });
    return {
      ...menu,
      deliveryCityMatchesSearch,
      etaBasis: deliveryCityMatchesSearch ? 'saved_delivery_address' : 'city_centroid',
    };
  });

  app.get('/api/cart', { preHandler: auth }, async (request) =>
    carts.getActiveCart(requireAuth(request).id),
  );
  app.put('/api/cart/items', { preHandler: auth }, async (request) =>
    carts.applyAddToCart(requireAuth(request).id, parseBody(addToCartInputSchema, request.body)),
  );
  app.delete('/api/cart/items/:dishId', { preHandler: auth }, async (request) => {
    const { dishId } = parseParams(
      z.object({ dishId: z.string().regex(/^D\d{4}$/) }).strict(),
      request.params,
    );
    return carts.applyAddToCart(requireAuth(request).id, { dishId, quantity: 0 });
  });

  app.post('/api/orders/preview', { preHandler: auth }, async (request) => {
    const body = parseBody(z.object({}).strict(), request.body ?? {});
    void body;
    return orders.createPreview(requireAuth(request).id);
  });

  app.get('/api/orders/preview/:previewId', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const { previewId } = parseParams(
      z.object({ previewId: z.string().uuid() }).strict(),
      request.params,
    );
    const row = await prisma.orderConfirmation.findFirst({
      where: { previewId, userId: user.id },
      select: {
        previewId: true,
        snapshotJson: true,
        totalPaise: true,
        etaMinutes: true,
        expiresAt: true,
        status: true,
        requiresHighValueApproval: true,
        highValueApprovedAt: true,
      },
    });
    if (row === null) throw new DomainError('NOT_FOUND', 'Preview was not found.');
    return row;
  });

  app.post('/api/orders/preview/:previewId/approve', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    parseBody(z.object({}).strict(), request.body ?? {});
    const { previewId } = parseParams(
      z.object({ previewId: z.string().uuid() }).strict(),
      request.params,
    );
    return orders.approveHighValue(user.id, previewId, 'WEB_UI');
  });

  app.get('/api/orders', { preHandler: auth }, async (request) => {
    const query = parseQuery(
      z.object({ limit: z.coerce.number().int().min(1).max(10).optional() }).strict(),
      request.query,
    );
    return { orders: await orders.trackOrders(requireAuth(request).id, { limit: query.limit }) };
  });

  app.get('/api/orders/:orderId', { preHandler: auth }, async (request) => {
    const { orderId } = parseParams(
      z.object({ orderId: z.string().uuid() }).strict(),
      request.params,
    );
    const rows = await orders.trackOrders(requireAuth(request).id, { orderId });
    return rows[0];
  });

  app.post('/api/orders/:orderId/cancel', { preHandler: auth }, async (request) => {
    const { orderId } = parseParams(
      z.object({ orderId: z.string().uuid() }).strict(),
      request.params,
    );
    const body = parseBody(cancelOrderBodySchema, request.body ?? {});
    return orders.cancelOrder(requireAuth(request).id, orderId, body);
  });

  app.post('/api/conversations', { preHandler: auth }, async (request, reply) => {
    const user = requireAuth(request);
    const body = parseBody(conversationCreateSchema, request.body ?? {});
    const conversation = await prisma.conversation.create({
      data: { userId: user.id, title: body.title ?? null },
    });
    return reply.code(201).send(conversation);
  });

  app.get('/api/conversations', { preHandler: auth }, async (request) => {
    const rows = await prisma.conversation.findMany({
      where: { userId: requireAuth(request).id },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    return { conversations: rows };
  });

  app.get('/api/conversations/:conversationId', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const { conversationId } = parseParams(
      z.object({ conversationId: z.string().uuid() }).strict(),
      request.params,
    );
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, userId: user.id },
      include: {
        messages: { orderBy: { createdAt: 'asc' }, take: 200 },
        toolInvocations: { orderBy: { createdAt: 'asc' }, take: 200 },
      },
    });
    if (conversation === null) throw new DomainError('NOT_FOUND', 'Conversation was not found.');
    return conversation;
  });

  app.patch('/api/conversations/:conversationId/state', { preHandler: auth }, async (request) => {
    const user = requireAuth(request);
    const { conversationId } = parseParams(
      z.object({ conversationId: z.string().uuid() }).strict(),
      request.params,
    );
    const body = parseBody(
      z.object({ stateJson: z.record(z.string(), z.unknown()).nullable() }).strict(),
      request.body,
    );
    const updated = await prisma.conversation.updateMany({
      where: { id: conversationId, userId: user.id },
      data: {
        stateJson:
          body.stateJson === null ? Prisma.DbNull : (body.stateJson as Prisma.InputJsonValue),
      },
    });
    if (updated.count === 0) throw new DomainError('NOT_FOUND', 'Conversation was not found.');
    return { saved: true };
  });

  app.post(
    '/api/conversations/:conversationId/messages',
    { preHandler: auth },
    async (request, reply) => {
      const user = requireAuth(request);
      const { conversationId } = parseParams(
        z.object({ conversationId: z.string().uuid() }).strict(),
        request.params,
      );
      const body = parseBody(messageSchema, request.body);
      const owned = await prisma.conversation.findFirst({
        where: { id: conversationId, userId: user.id },
        select: { id: true },
      });
      if (owned === null) throw new DomainError('NOT_FOUND', 'Conversation was not found.');
      const message = await prisma.conversationMessage.create({
        data: { conversationId, ...body, content: redactConversationContent(body.content) },
      });
      return reply.code(201).send(message);
    },
  );

  app.post(
    '/api/conversations/:conversationId/tool-invocations',
    { preHandler: auth },
    async (request, reply) => {
      const user = requireAuth(request);
      const { conversationId } = parseParams(
        z.object({ conversationId: z.string().uuid() }).strict(),
        request.params,
      );
      const body = parseBody(toolInvocationSchema, request.body);
      const owned = await prisma.conversation.findFirst({
        where: { id: conversationId, userId: user.id },
        select: { id: true },
      });
      if (owned === null) throw new DomainError('NOT_FOUND', 'Conversation was not found.');
      if (body.messageId !== undefined) {
        const message = await prisma.conversationMessage.findFirst({
          where: { id: body.messageId, conversationId },
          select: { id: true },
        });
        if (message === null)
          throw new DomainError('NOT_FOUND', 'Conversation message was not found.');
      }
      const invocation = await prisma.toolInvocation.create({
        data: {
          conversationId,
          messageId: body.messageId ?? null,
          toolName: body.toolName,
          argumentsRedacted: redactSensitiveValues(body.argumentsRedacted) as Prisma.InputJsonValue,
          resultSummary:
            body.resultSummary === undefined
              ? Prisma.JsonNull
              : (redactSensitiveValues(body.resultSummary) as Prisma.InputJsonValue),
          status: body.status,
          errorCode: body.errorCode ?? null,
          latencyMs: body.latencyMs ?? null,
        },
      });
      return reply.code(201).send(invocation);
    },
  );
}

const getMenuQuerySchema = z
  .object({
    query: z.string().min(1).max(100).optional(),
    ignoreBudget: z.preprocess((value) => {
      if (value === undefined || typeof value === 'boolean') return value;
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    }, z.boolean().optional()),
    maxDishPriceRupees: z.coerce.number().int().positive().optional(),
    maxEtaMinutes: z.coerce.number().int().min(1).max(180).optional(),
    minSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    maxSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    jainFriendly: z.preprocess((value) => {
      if (value === undefined || typeof value === 'boolean') return value;
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    }, z.boolean().optional()),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();

const cancelOrderBodySchema = z.object({ reason: z.string().max(200).optional() }).strict();
const toolInvocationSchema = z
  .object({
    messageId: z.string().uuid().optional(),
    toolName: z.string().trim().min(1).max(100),
    argumentsRedacted: z.record(z.string(), z.unknown()),
    resultSummary: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(['STARTED', 'SUCCEEDED', 'FAILED']).default('STARTED'),
    errorCode: z.string().max(100).optional(),
    latencyMs: z.number().int().nonnegative().max(600_000).optional(),
  })
  .strict();

function redactSensitiveValues(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[REDACTED:DEPTH_LIMIT]';
  if (Array.isArray(value))
    return value.slice(0, 100).map((item) => redactSensitiveValues(item, depth + 1));
  if (typeof value === 'object' && value !== null) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, 100)) {
      if (/authorization|cookie|password|token|secret|confirmation|api.?key/i.test(key)) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = redactSensitiveValues(item, depth + 1);
      }
    }
    return output;
  }
  if (typeof value === 'string') return value.slice(0, 4_000);
  if (
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  return '[REDACTED:UNSUPPORTED]';
}

function redactConversationContent(content: string): string {
  return content
    .replace(
      /(["']?(?:confirmationId|token|authorization|password|secret)["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/-]{16,}(["']?)/gi,
      '$1[REDACTED]$2',
    )
    .replace(/\b(?:tg_personal_|tg_eval_|tg_bridge_)[A-Za-z0-9_-]{32,}\b/g, '[REDACTED]');
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  if (leftBytes.length !== rightBytes.length) return false;
  return timingSafeEqual(leftBytes, rightBytes);
}

import { timingSafeEqual } from 'node:crypto';

export interface ApiAppOptions {
  env?: ApiEnv;
  prisma?: PrismaClient;
}

export async function buildApiApp(options: ApiAppOptions = {}) {
  const env = options.env ?? loadApiEnv();
  const app = createApiServer(env);
  app.decorateRequest('authUser', null);

  const prisma = options.prisma ?? createPrismaClient(env.DATABASE_URL);
  const ownsPrisma = options.prisma === undefined;

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(cors, {
    origin: env.WEB_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-Eval-Secret', 'X-Request-Id'],
  });
  await app.register(rateLimit, {
    global: true,
    max: env.NODE_ENV === 'test' ? 2_000 : 120,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.ip,
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) {
      const status =
        error.code === 'UNAUTHENTICATED'
          ? 401
          : error.code === 'FORBIDDEN'
            ? 403
            : error.code === 'NOT_FOUND' || error.code === 'ORDER_NOT_FOUND'
              ? 404
              : error.code === 'RATE_LIMITED'
                ? 429
                : 400;
      return reply.code(status).send({ error: error.toJSON() });
    }
    if (error instanceof z.ZodError) {
      return reply.code(400).send({
        error: { code: 'INVALID_ARGUMENT', message: 'Request is invalid.' },
      });
    }
    if (
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      error.statusCode === 429
    ) {
      return reply.code(429).send({
        error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.' },
      });
    }
    request.log.error({ err: error }, 'API request failed');
    return reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
    });
  });

  app.addHook('onClose', async () => {
    if (ownsPrisma) await prisma.$disconnect();
  });

  app.get('/health', async () => ({ status: 'ok', service: 'api', version: '0.1.0' }));
  app.get('/ready', async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { status: 'ok', service: 'api', database: 'ok' };
    } catch (error) {
      app.log.error({ err: error }, 'database readiness check failed');
      return reply
        .code(503)
        .send({ status: 'unavailable', service: 'api', database: 'unavailable' });
    }
  });

  await registerRoutes(app, env, prisma);
  return app;
}
