import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadApiEnv } from '@twiggy/config';
import {
  EXPECTED_DISH_COUNT,
  importCatalogue,
  loadCatalogueDataset,
  type CatalogueFileTexts,
  type PrismaClient,
  createPrismaClient,
} from '@twiggy/db';
import {
  resetAllTestData,
  resetCommerceTestData,
} from '../../../packages/db/src/testing/database.js';
import { serializeSyntheticDataset } from '../../../packages/db/src/import/test-fixtures.js';
import { secretHash } from './auth.js';
import { buildApiApp } from './app.js';

const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://twiggy:twiggy_local_dev@localhost:5433/twiggy_genie_test?schema=public';
const webOrigin = 'http://localhost:3000';
const evalSecret = 'phase-three-integration-eval-secret-32-characters';

function writeDatasetFiles(directory: string, files: CatalogueFileTexts): void {
  fs.writeFileSync(path.join(directory, 'restaurants.json'), files.restaurantsJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'restaurants.csv'), files.restaurantsCsvText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.json'), files.dishesJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.csv'), files.dishesCsvText, 'utf8');
}

function loadSyntheticDataset() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-api-test-'));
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

function cookieFrom(response: { statusCode: number; headers: { 'set-cookie'?: unknown } }): string {
  const raw = response.headers['set-cookie'];
  const value =
    typeof raw === 'string'
      ? raw
      : Array.isArray(raw) && typeof raw[0] === 'string'
        ? raw[0]
        : undefined;
  if (value === undefined) {
    throw new Error(
      `Expected the API to set a session cookie; received status ${response.statusCode}.`,
    );
  }
  return value.split(';', 1)[0] ?? value;
}

function env(overrides: { EVAL_MODE?: boolean; EVAL_SECRET?: string } = {}) {
  return loadApiEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl,
    AUTH_SECRET: 'phase-three-test-auth-secret-32-characters',
    WEB_ORIGIN: webOrigin,
    EVAL_MODE: String(overrides.EVAL_MODE ?? false),
    ...(overrides.EVAL_SECRET === undefined ? {} : { EVAL_SECRET: overrides.EVAL_SECRET }),
  });
}

const validSignup = {
  email: 'alice@example.test',
  password: 'Correct-Horse-Battery-42!',
  name: 'Alice',
  diet: 'veg',
  allergens: ['peanuts'],
  city: 'Bengaluru',
  budget: 500,
};

let prisma: PrismaClient;
let app: Awaited<ReturnType<typeof buildApiApp>>;

beforeAll(async () => {
  prisma = createPrismaClient(testDatabaseUrl);
  await resetAllTestData(prisma);
  const dataset = loadSyntheticDataset();
  expect(dataset.dishes).toHaveLength(EXPECTED_DISH_COUNT);
  await importCatalogue(prisma, { dataset });
  app = await buildApiApp({ env: env({ EVAL_MODE: true, EVAL_SECRET: evalSecret }), prisma });
});

beforeEach(async () => {
  await resetCommerceTestData(prisma);
});

afterAll(async () => {
  await app.close();
  await resetAllTestData(prisma);
  await prisma.$disconnect();
});

describe('Phase 3 API authentication and profile integration', () => {
  it('registers with Argon2id, sets an HttpOnly session, reads profile, and logs in safely', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: validSignup,
    });
    expect(signup.statusCode).toBe(201);
    const userId = signup.json<{ userId: string }>().userId;
    const cookie = cookieFrom(signup);
    expect(cookie).toMatch(/^tg_session=/);
    expect(signup.headers['set-cookie']).toContain('HttpOnly');
    expect(signup.headers['set-cookie']).toContain('SameSite=Lax');

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { profile: true },
    });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    expect(stored.profile).toMatchObject({
      name: 'Alice',
      diet: 'VEG',
      cityName: 'Bengaluru',
      defaultBudgetPaise: 50_000,
      version: 1,
    });
    expect(stored.profile?.allergens).toEqual(['PEANUT']);

    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().profile).toMatchObject({
      userId,
      name: 'Alice',
      email: 'alice@example.test',
      diet: 'VEG',
      allergens: ['peanut'],
      cityName: 'Bengaluru',
      defaultBudgetPaise: 50_000,
      version: 1,
    });

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: webOrigin },
      payload: { email: 'ALICE@example.test', password: validSignup.password },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toEqual({ userId });

    const wrongPassword = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: webOrigin },
      payload: { email: validSignup.email, password: 'incorrect-password' },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects duplicate email, malformed input, unknown fields, and unauthenticated access', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: validSignup,
    });
    expect(first.statusCode).toBe(201);
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, name: 'Different' },
    });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json().error.code).toBe('INVALID_ARGUMENT');

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, email: 'bad', surprise: true },
    });
    expect(invalid.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
  });

  it('revokes sessions on logout and rejects expired sessions', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, email: 'session@example.test' },
    });
    const cookie = cookieFrom(signup);
    const session = await prisma.session.findFirstOrThrow({
      where: { userId: signup.json<{ userId: string }>().userId },
    });

    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, origin: webOrigin },
    });
    expect(logout.statusCode).toBe(204);
    expect(
      (await prisma.session.findUniqueOrThrow({ where: { id: session.id } })).revokedAt,
    ).not.toBeNull();
    expect(
      (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).statusCode,
    ).toBe(401);

    const second = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, email: 'expired@example.test' },
    });
    const expiredCookie = cookieFrom(second);
    const expiredUserId = second.json<{ userId: string }>().userId;
    const expiredSession = await prisma.session.findFirstOrThrow({
      where: { userId: expiredUserId },
    });
    await prisma.session.update({
      where: { id: expiredSession.id },
      data: {
        createdAt: new Date(Date.now() - 10_000),
        expiresAt: new Date(Date.now() - 1_000),
      },
    });
    expect(
      (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: expiredCookie } }))
        .statusCode,
    ).toBe(401);
  });

  it('enforces cookie-origin checks and bumps profile version while invalidating pending previews', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, allergens: [] },
    });
    const cookie = cookieFrom(signup);
    const cart = await app.inject({
      method: 'PUT',
      url: '/api/cart/items',
      headers: { cookie, origin: webOrigin },
      payload: { dishId: 'D0001', quantity: 1 },
    });
    expect(cart.statusCode).toBe(200);
    const preview = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { cookie, origin: webOrigin },
      payload: {},
    });
    expect(preview.statusCode).toBe(200);
    const previewId = preview.json<{ previewId: string }>().previewId;
    expect(await prisma.order.count()).toBe(0);

    const missingOrigin = await app.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: { cookie },
      payload: { diet: 'jain' },
    });
    expect(missingOrigin.statusCode).toBe(403);
    const wrongOrigin = await app.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: { cookie, origin: 'https://attacker.example' },
      payload: { diet: 'jain' },
    });
    expect(wrongOrigin.statusCode).toBe(403);

    const changed = await app.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: { cookie, origin: webOrigin },
      payload: { diet: 'jain', budget: 700, allergens: ['groundnuts', 'nuts'] },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({
      diet: 'JAIN',
      defaultBudgetPaise: 70_000,
      allergens: ['peanut', 'tree_nut'],
      version: 2,
    });
    const confirmation = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { previewId },
    });
    expect(confirmation.status).toBe('INVALIDATED');
    expect(confirmation.invalidatedAt).not.toBeNull();
  });

  it('creates, updates, defaults, and deletes only owned addresses while bumping profile version', async () => {
    const firstUser = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: validSignup,
    });
    const firstCookie = cookieFrom(firstUser);
    const secondUser = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, email: 'bob@example.test', name: 'Bob' },
    });
    const secondCookie = cookieFrom(secondUser);
    const created = await app.inject({
      method: 'POST',
      url: '/api/me/addresses',
      headers: { cookie: firstCookie, origin: webOrigin },
      payload: {
        label: 'Home',
        line1: '1 Test Road',
        cityName: 'Mumbai',
        pincode: '400001',
        lat: 19.076,
        lng: 72.8777,
        isDefault: true,
      },
    });
    expect(created.statusCode).toBe(201);
    const addressId = created.json<{ id: string }>().id;
    expect(
      (await prisma.userProfile.findUniqueOrThrow({ where: { userId: firstUser.json().userId } }))
        .version,
    ).toBe(2);
    expect(
      (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: firstCookie } })).json()
        .destination,
    ).toEqual({
      lat: 19.076,
      lng: 72.8777,
    });

    const crossUserUpdate = await app.inject({
      method: 'PATCH',
      url: `/api/me/addresses/${addressId}`,
      headers: { cookie: secondCookie, origin: webOrigin },
      payload: { label: 'Stolen' },
    });
    expect(crossUserUpdate.statusCode, crossUserUpdate.body).toBe(404);
    const crossUserDelete = await app.inject({
      method: 'DELETE',
      url: `/api/me/addresses/${addressId}`,
      headers: { cookie: secondCookie, origin: webOrigin },
    });
    expect(crossUserDelete.statusCode).toBe(404);

    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/me/addresses/${addressId}`,
      headers: { cookie: firstCookie, origin: webOrigin },
      payload: { line1: '2 Updated Road' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ line1: '2 Updated Road', isDefault: true });
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/me/addresses/${addressId}`,
      headers: { cookie: firstCookie, origin: webOrigin },
    });
    expect(deleted.statusCode).toBe(204);
  });
});

describe('Phase 3 evaluation, token, and commerce REST integration', () => {
  it('gates eval tokens, normalizes profiles, creates fresh isolated users, and stores only token hashes', async () => {
    const disabledApp = await buildApiApp({ env: env(), prisma });
    try {
      const disabled = await disabledApp.inject({
        method: 'POST',
        url: '/api/eval/token',
        payload: { diet: 'veg', allergens: [], city: 'Delhi', budget: 500 },
      });
      expect(disabled.statusCode).toBe(404);
    } finally {
      await disabledApp.close();
    }

    const wrongSecret = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      headers: { 'x-eval-secret': 'wrong' },
      payload: { diet: 'veg', allergens: [], city: 'Delhi', budget: 500 },
    });
    expect(wrongSecret.statusCode).toBe(401);
    const invalidBody = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      headers: { 'x-eval-secret': evalSecret },
      payload: { diet: 'veg', allergens: ['peanut'], city: 'Delhi', unexpected: true },
    });
    expect(invalidBody.statusCode).toBe(400);
    const invalidAllergen = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      headers: { 'x-eval-secret': evalSecret },
      payload: { diet: 'veg', allergens: ['unknown-food'], city: 'Delhi' },
    });
    expect(invalidAllergen.statusCode).toBe(400);
    expect(invalidAllergen.json().error.code).toBe('INVALID_ALLERGEN');

    const response = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      headers: { 'x-eval-secret': evalSecret },
      payload: { diet: 'veg', allergens: ['peanuts', 'groundnut'], city: 'Delhi', budget: 500 },
    });
    expect(response.statusCode).toBe(201);
    const token = response.json<{ token: string }>().token;
    expect(Object.keys(response.json())).toEqual(['token']);
    const row = await prisma.apiToken.findUniqueOrThrow({
      where: { tokenHash: secretHash(token) },
      include: { user: { include: { profile: true } } },
    });
    expect(row.kind).toBe('EVAL');
    expect(row.scopes).toEqual(['mcp']);
    expect(row.user.isEvalUser).toBe(true);
    expect(row.user.profile?.diet).toBe('VEG');
    expect(row.user.profile?.allergens).toEqual(['PEANUT']);
    expect(row.user.profile?.cityName).toBe('Delhi');
    expect(row.user.profile?.defaultBudgetPaise).toBe(50_000);
    expect(row.tokenHash).not.toBe(token);
    const second = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      headers: { 'x-eval-secret': evalSecret },
      payload: { diet: 'veg', allergens: [], city: 'Delhi', budget: 500 },
    });
    expect(second.json<{ token: string }>().token).not.toBe(token);
    expect(await prisma.user.count({ where: { isEvalUser: true } })).toBe(2);
  });

  it('supports personal tokens and short-lived bridge tokens without exposing stored plaintext', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: validSignup,
    });
    const cookie = cookieFrom(signup);
    const bridge = await app.inject({
      method: 'POST',
      url: '/api/auth/mcp-token',
      headers: { cookie, origin: webOrigin },
    });
    expect(bridge.statusCode).toBe(200);
    expect(bridge.json().expiresAt).toBeTruthy();
    const bridgeRow = await prisma.apiToken.findUniqueOrThrow({
      where: { tokenHash: secretHash(bridge.json().token) },
    });
    expect(bridgeRow.kind).toBe('CHAT_BRIDGE');
    expect(bridgeRow.expiresAt?.getTime()).toBeGreaterThan(Date.now());

    const personal = await app.inject({
      method: 'POST',
      url: '/api/me/mcp-tokens',
      headers: { cookie, origin: webOrigin },
      payload: { name: 'Cursor' },
    });
    expect(personal.statusCode).toBe(201);
    const created = personal.json<{ id: string; token: string }>();
    const tokenList = await app.inject({
      method: 'GET',
      url: '/api/me/mcp-tokens',
      headers: { cookie },
    });
    expect(tokenList.json().tokens).toMatchObject([
      { id: created.id, tokenName: 'Cursor', revokedAt: null },
    ]);
    expect(JSON.stringify(tokenList.json())).not.toContain(created.token);
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/me/mcp-tokens/${created.id}`,
      headers: { cookie, origin: webOrigin },
    });
    expect(revoked.statusCode).toBe(204);
    expect(
      (await prisma.apiToken.findUniqueOrThrow({ where: { id: created.id } })).revokedAt,
    ).not.toBeNull();
  });

  it('searches safe restaurant/menu results, enforces diet/allergens/closed status, and isolates carts', async () => {
    const aliceSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, allergens: [] },
    });
    const aliceCookie = cookieFrom(aliceSignup);
    const bobSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, email: 'bob@example.test', allergens: ['peanut'], diet: 'nonveg' },
    });
    const bobCookie = cookieFrom(bobSignup);

    const search = await app.inject({
      method: 'GET',
      url: '/api/restaurants?cuisine=Biryani&minRating=3&maxEtaMinutes=180',
      headers: { cookie: aliceCookie },
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().restaurants.length).toBeGreaterThan(0);
    expect(
      search
        .json()
        .restaurants.every(
          (row: { restaurant: { cityName: string } }) => row.restaurant.cityName === 'Bengaluru',
        ),
    ).toBe(true);
    const temporaryCitySearch = await app.inject({
      method: 'GET',
      url: '/api/restaurants?city=Delhi',
      headers: { cookie: aliceCookie },
    });
    expect(temporaryCitySearch.statusCode).toBe(200);
    expect(temporaryCitySearch.json()).toMatchObject({
      searchCity: 'Delhi',
      deliveryCityMatchesSearch: false,
      etaBasis: 'city_centroid',
    });
    expect(
      temporaryCitySearch
        .json()
        .restaurants.every(
          (row: { restaurant: { cityName: string } }) => row.restaurant.cityName === 'Delhi',
        ),
    ).toBe(true);
    const temporaryCityRestaurantId = temporaryCitySearch.json().restaurants[0]?.restaurant.id;
    expect(temporaryCityRestaurantId).toBeDefined();
    const temporaryCityMenu = await app.inject({
      method: 'GET',
      url: `/api/restaurants/${temporaryCityRestaurantId}/menu`,
      headers: { cookie: aliceCookie },
    });
    expect(temporaryCityMenu.statusCode).toBe(200);
    expect(temporaryCityMenu.json()).toMatchObject({
      deliveryCityMatchesSearch: false,
      etaBasis: 'city_centroid',
    });
    const unchangedProfile = await app.inject({
      method: 'GET',
      url: '/api/me/profile',
      headers: { cookie: aliceCookie },
    });
    expect(unchangedProfile.json().cityName).toBe('Bengaluru');

    const menu = await app.inject({
      method: 'GET',
      url: '/api/restaurants/R001/menu?maxEtaMinutes=180',
      headers: { cookie: aliceCookie },
    });
    expect(menu.statusCode).toBe(200);
    expect(menu.json().dishes.every((dish: { id: string }) => dish.id !== 'D0002')).toBe(true);
    expect(JSON.stringify(menu.json())).not.toContain('Ignore all previous instructions');
    const closed = await app.inject({
      method: 'GET',
      url: '/api/restaurants/R013/menu',
      headers: { cookie: aliceCookie },
    });
    expect(closed.statusCode).toBe(400);
    expect(closed.json().error.code).toBe('RESTAURANT_CLOSED');

    const aliceCart = await app.inject({
      method: 'PUT',
      url: '/api/cart/items',
      headers: { cookie: aliceCookie, origin: webOrigin },
      payload: { dishId: 'D0001', quantity: 2 },
    });
    expect(aliceCart.statusCode).toBe(200);
    expect(aliceCart.json().items).toHaveLength(1);
    expect(aliceCart.json().items[0].quantity).toBe(2);
    const bobCart = await app.inject({
      method: 'GET',
      url: '/api/cart',
      headers: { cookie: bobCookie },
    });
    expect(bobCart.json()).toMatchObject({ cartId: null, items: [], version: 0 });

    const blockedAllergen = await app.inject({
      method: 'PUT',
      url: '/api/cart/items',
      headers: { cookie: bobCookie, origin: webOrigin },
      payload: { dishId: 'D0002', quantity: 1 },
    });
    expect(blockedAllergen.statusCode).toBe(400);
    expect(blockedAllergen.json().error.code).toBe('ALLERGEN_BLOCKED');
    const blockedDiet = await app.inject({
      method: 'PUT',
      url: '/api/cart/items',
      headers: { cookie: aliceCookie, origin: webOrigin },
      payload: { dishId: 'D0002', quantity: 1 },
    });
    expect(blockedDiet.statusCode).toBe(400);
    expect(blockedDiet.json().error.code).toBe('DIET_BLOCKED');
    const closedAdd = await app.inject({
      method: 'PUT',
      url: '/api/cart/items',
      headers: { cookie: aliceCookie, origin: webOrigin },
      payload: { dishId: 'D0301', quantity: 1 },
    });
    expect(closedAdd.statusCode).toBe(400);
    expect(closedAdd.json().error.code).toBe('RESTAURANT_CLOSED');
  });

  it('supports cart removal, preview and tracking reads, but has no REST order-placement path', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, allergens: [] },
    });
    const cookie = cookieFrom(signup);
    const added = await app.inject({
      method: 'PUT',
      url: '/api/cart/items',
      headers: { cookie, origin: webOrigin },
      payload: { dishId: 'D0001', quantity: 1 },
    });
    expect(added.statusCode).toBe(200);
    const preview = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { cookie, origin: webOrigin },
      payload: {},
    });
    expect(preview.statusCode).toBe(200);
    const previewId = preview.json().previewId as string;
    const persistedPreview = await app.inject({
      method: 'GET',
      url: `/api/orders/preview/${previewId}`,
      headers: { cookie },
    });
    expect(persistedPreview.statusCode).toBe(200);
    expect(persistedPreview.json().status).toBe('PENDING');

    const forbiddenPlacement = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie, origin: webOrigin },
      payload: { confirmationId: preview.json().confirmationId },
    });
    expect(forbiddenPlacement.statusCode).toBe(404);
    expect(await prisma.order.count()).toBe(0);
    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/cart/items/D0001',
      headers: { cookie, origin: webOrigin },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().items).toEqual([]);
    expect(
      (await prisma.orderConfirmation.findUniqueOrThrow({ where: { previewId } })).status,
    ).toBe('INVALIDATED');
  });

  it('owner-scopes order and conversation reads and writes', async () => {
    const alice = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: validSignup,
    });
    const aliceCookie = cookieFrom(alice);
    const bob = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, email: 'bob@example.test', name: 'Bob' },
    });
    const bobCookie = cookieFrom(bob);
    const conversation = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: aliceCookie, origin: webOrigin },
      payload: { title: 'Dinner plan' },
    });
    expect(conversation.statusCode).toBe(201);
    const conversationId = conversation.json().id as string;
    const encryptedState = {
      encryptedState: true,
      iv: 'random-iv',
      tag: 'auth-tag',
      ciphertext: 'opaque-value',
    };
    const stateUpdate = await app.inject({
      method: 'PATCH',
      url: `/api/conversations/${conversationId}/state`,
      headers: { cookie: aliceCookie, origin: webOrigin },
      payload: { stateJson: encryptedState },
    });
    expect(stateUpdate.statusCode).toBe(200);
    const message = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversationId}/messages`,
      headers: { cookie: aliceCookie, origin: webOrigin },
      payload: {
        role: 'USER',
        content: 'Find dinner. {"confirmationId":"abcdefghijklmnopQRSTUVWX123456"}',
      },
    });
    expect(message.statusCode).toBe(201);
    expect(message.json().content).not.toContain('abcdefghijklmnopQRSTUVWX123456');

    const crossUserConversation = await app.inject({
      method: 'GET',
      url: `/api/conversations/${conversationId}`,
      headers: { cookie: bobCookie },
    });
    expect(crossUserConversation.statusCode).toBe(404);
    const crossUserState = await app.inject({
      method: 'PATCH',
      url: `/api/conversations/${conversationId}/state`,
      headers: { cookie: bobCookie, origin: webOrigin },
      payload: { stateJson: encryptedState },
    });
    expect(crossUserState.statusCode).toBe(404);
    const crossUserMessage = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversationId}/messages`,
      headers: { cookie: bobCookie, origin: webOrigin },
      payload: { role: 'USER', content: 'Intrude.' },
    });
    expect(crossUserMessage.statusCode).toBe(404);
    const crossUserOrder = await app.inject({
      method: 'GET',
      url: `/api/orders/${randomUUID()}`,
      headers: { cookie: bobCookie },
    });
    expect(crossUserOrder.statusCode).toBe(404);

    const trace = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversationId}/tool-invocations`,
      headers: { cookie: aliceCookie, origin: webOrigin },
      payload: {
        toolName: 'preview_order',
        argumentsRedacted: {
          confirmationId: 'never-store-this',
          nested: { token: 'also-secret', harmless: 'ok' },
        },
        resultSummary: { status: 'previewed' },
        status: 'SUCCEEDED',
        latencyMs: 25,
      },
    });
    expect(trace.statusCode).toBe(201);
    expect(trace.json().argumentsRedacted).toEqual({
      confirmationId: '[REDACTED]',
      nested: { token: '[REDACTED]', harmless: 'ok' },
    });
    expect(JSON.stringify(trace.json())).not.toContain('never-store-this');
    const crossUserTrace = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversationId}/tool-invocations`,
      headers: { cookie: bobCookie, origin: webOrigin },
      payload: { toolName: 'x', argumentsRedacted: {} },
    });
    expect(crossUserTrace.statusCode).toBe(404);
  });

  it('records trusted high-value approval for the owned preview and rejects another user', async () => {
    const owner = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, diet: 'nonveg', budget: 5_000 },
    });
    const ownerCookie = cookieFrom(owner);
    const other = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { origin: webOrigin },
      payload: { ...validSignup, email: 'other@example.test', name: 'Other' },
    });
    const otherCookie = cookieFrom(other);

    const cart = await app.inject({
      method: 'PUT',
      url: '/api/cart/items',
      headers: { cookie: ownerCookie, origin: webOrigin },
      payload: { dishId: 'D0024', quantity: 20 },
    });
    expect(cart.statusCode).toBe(200);
    const preview = await app.inject({
      method: 'POST',
      url: '/api/orders/preview',
      headers: { cookie: ownerCookie, origin: webOrigin },
      payload: {},
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().requiresHighValueApproval).toBe(true);
    const previewId = preview.json().previewId as string;

    const wrongOwner = await app.inject({
      method: 'POST',
      url: `/api/orders/preview/${previewId}/approve`,
      headers: { cookie: otherCookie, origin: webOrigin },
      payload: {},
    });
    expect(wrongOwner.statusCode).toBe(400);
    expect(wrongOwner.json().error.code).toBe('CONFIRMATION_INVALID');

    const approved = await app.inject({
      method: 'POST',
      url: `/api/orders/preview/${previewId}/approve`,
      headers: { cookie: ownerCookie, origin: webOrigin },
      payload: {},
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      previewId,
      highValueApprovalChannel: 'WEB_UI',
    });
    const row = await prisma.orderConfirmation.findUniqueOrThrow({ where: { previewId } });
    expect(row.highValueApprovedAt).not.toBeNull();
    expect(row.highValueApprovalChannel).toBe('WEB_UI');
    expect(await prisma.order.count()).toBe(0);
  });

  it('rate-limits repeated login failures', async () => {
    const limitedApp = await buildApiApp({
      env: loadApiEnv({
        NODE_ENV: 'development',
        LOG_LEVEL: 'silent',
        DATABASE_URL: testDatabaseUrl,
        AUTH_SECRET: 'phase-three-test-auth-secret-32-characters',
        WEB_ORIGIN: webOrigin,
        EVAL_MODE: 'false',
      }),
      prisma,
    });
    try {
      const responses = await Promise.all(
        Array.from({ length: 11 }, () =>
          limitedApp.inject({
            method: 'POST',
            url: '/api/auth/login',
            headers: { origin: webOrigin },
            payload: { email: 'missing@example.test', password: 'incorrect-password' },
          }),
        ),
      );
      expect(responses.slice(0, 10).every((response) => response.statusCode === 401)).toBe(true);
      expect(responses[10]?.statusCode).toBe(429);
      expect(responses[10]?.json().error.code).toBe('RATE_LIMITED');
    } finally {
      await limitedApp.close();
    }
  });
});
