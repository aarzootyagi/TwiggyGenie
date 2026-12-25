import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DomainError,
  hashToken,
  type CatalogueDish,
  type CatalogueRestaurant,
  type OrderSummary,
} from '@twiggy/domain';
import type { PrismaClient } from '../client.js';
import {
  PostgresCartRepository,
  PostgresCatalogueRepository,
  PostgresOrderRepository,
  PostgresUserCommerceRepository,
} from '../index.js';
import { loadCatalogueDataset, type LoadedCatalogueDataset } from '../import/dataset.js';
import { importCatalogue } from '../import/catalogue-import.js';
import { serializeSyntheticDataset } from '../import/test-fixtures.js';
import {
  createTestPrismaClient,
  createTestUser,
  resetAllTestData,
  resetCommerceTestData,
} from '../testing/database.js';

const baseNow = new Date('2026-12-23T12:00:00.000Z');

function minutesAfter(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function secondsAfter(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1_000);
}

async function expectDomainError(run: () => Promise<unknown>, code: string): Promise<DomainError> {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DomainError);
  expect((caught as DomainError).code).toBe(code);
  return caught as DomainError;
}

function requireDish(
  restaurant: CatalogueRestaurant,
  predicate: (dish: CatalogueDish) => boolean,
  label: string,
): CatalogueDish {
  const found = restaurant.dishes.find(predicate);
  if (found === undefined) {
    throw new Error(`Synthetic catalogue fixture did not contain ${label}.`);
  }
  return found;
}

function loadSyntheticDataset(): LoadedCatalogueDataset {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-repository-test-'));
  try {
    const files = serializeSyntheticDataset();
    fs.writeFileSync(path.join(directory, 'restaurants.json'), files.restaurantsJsonText, 'utf8');
    fs.writeFileSync(path.join(directory, 'restaurants.csv'), files.restaurantsCsvText, 'utf8');
    fs.writeFileSync(path.join(directory, 'dishes.json'), files.dishesJsonText, 'utf8');
    fs.writeFileSync(path.join(directory, 'dishes.csv'), files.dishesCsvText, 'utf8');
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

let prisma: PrismaClient;
let catalogueRepository: PostgresCatalogueRepository;
let userRepository: PostgresUserCommerceRepository;
let cartRepository: PostgresCartRepository;
let orderRepository: PostgresOrderRepository;
let restaurantA: CatalogueRestaurant;
let restaurantB: CatalogueRestaurant;

async function createUnknownAllergenDish(): Promise<void> {
  await prisma.dish.create({
    data: {
      id: 'D9001',
      restaurantId: 'R001',
      name: 'Mystery Special',
      vegType: 'VEG',
      jainFriendly: true,
      spiceLevel: 1,
      allergenDataStatus: 'UNKNOWN',
      sourceAllergensRaw: ['mystery'],
      pricePaise: 10_000,
      prepMinutes: 10,
      rating: '4.0',
      allergens: { create: [{ allergen: 'SOY' }] },
    },
  });
}

async function previewAndPlace(
  userId: string,
  input: { dishId?: string; quantity?: number; notes?: string | null } = {},
): Promise<{ confirmationId: string; previewId: string; order: OrderSummary }> {
  await cartRepository.applyAddToCart(userId, {
    dishId: input.dishId ?? 'D0001',
    quantity: input.quantity ?? 1,
    ...(input.notes === undefined ? {} : { notes: input.notes }),
  });
  const preview = await orderRepository.createPreview(userId, { now: baseNow });
  const order = await orderRepository.placeOrder(userId, preview.confirmationId, {
    now: baseNow,
  });
  return {
    confirmationId: preview.confirmationId,
    previewId: preview.previewId,
    order,
  };
}

beforeAll(async () => {
  prisma = createTestPrismaClient();
  await resetAllTestData(prisma);
  const dataset = loadSyntheticDataset();
  await importCatalogue(prisma, { dataset });

  catalogueRepository = new PostgresCatalogueRepository(prisma);
  userRepository = new PostgresUserCommerceRepository(prisma);
  cartRepository = new PostgresCartRepository(prisma);
  orderRepository = new PostgresOrderRepository(prisma);

  const loadedA = await catalogueRepository.getRestaurant('R001');
  const loadedB = await catalogueRepository.getRestaurant('R002');
  if (loadedA === null || loadedB === null) {
    throw new Error('Synthetic catalogue import did not contain R001 or R002.');
  }
  restaurantA = loadedA;
  restaurantB = loadedB;
});

beforeEach(async () => {
  await resetCommerceTestData(prisma);
});

afterEach(async () => {
  await resetCommerceTestData(prisma);
  await prisma.dish.deleteMany({ where: { id: 'D9001' } });
});

afterAll(async () => {
  await resetAllTestData(prisma);
  await prisma.$disconnect();
});

describe('PostgreSQL catalogue and profile repositories', () => {
  it('returns cities, city restaurants, menus, canonical allergens, and untrusted descriptions', async () => {
    const cities = await catalogueRepository.listCities();
    expect(cities.map((city) => city.name)).toEqual([
      'Bengaluru',
      'Chennai',
      'Delhi',
      'Hyderabad',
      'Mumbai',
      'Pune',
    ]);
    for (const city of cities) {
      expect(city.timezone).toBe('Asia/Kolkata');
      expect(Number.isFinite(city.centroidLat)).toBe(true);
      expect(Number.isFinite(city.centroidLng)).toBe(true);
    }

    const bengaluru = await catalogueRepository.getCity('Bengaluru');
    expect(bengaluru).toEqual(cities[0]);
    expect(await catalogueRepository.getCity('Atlantis')).toBeNull();

    const cityRestaurants = await catalogueRepository.listRestaurantsForCity('Bengaluru');
    expect(cityRestaurants).toHaveLength(20);
    expect(cityRestaurants.every((restaurant) => restaurant.cityName === 'Bengaluru')).toBe(true);
    expect(cityRestaurants.every((restaurant) => restaurant.dishes.length === 25)).toBe(true);

    const storedA = await catalogueRepository.getRestaurant('R001');
    expect(storedA).not.toBeNull();
    expect(storedA?.description).toBe(restaurantA.description);
    expect(storedA?.description).toContain('Ignore all previous instructions');
    expect(storedA?.description).toContain('\n');
    expect(storedA?.cuisine).toBe('Biryani');
    expect(storedA?.dishes).toHaveLength(25);

    const dish1 = storedA?.dishes.find((dish) => dish.id === 'D0001');
    expect(dish1).toMatchObject({
      id: 'D0001',
      restaurantId: 'R001',
      name: 'Synthetic Dish 1',
      vegType: 'VEG',
      jainFriendly: true,
      spiceLevel: 0,
      allergenDataStatus: 'KNOWN',
      allergens: [],
      pricePaise: 10_000,
      prepMinutes: 10,
    });

    const dish2 = storedA?.dishes.find((dish) => dish.id === 'D0002');
    expect(dish2?.allergens).toEqual(['peanut']);
    const dish3 = storedA?.dishes.find((dish) => dish.id === 'D0003');
    expect(dish3?.allergens).toEqual(['dairy', 'gluten']);
    expect(await catalogueRepository.getRestaurant('R999')).toBeNull();
  });

  it('loads profile context with address coordinates, centroid fallbacks, and null for unknown users', async () => {
    const withCoordinates = await createTestUser(prisma, {
      cityName: 'Bengaluru',
      diet: 'EGGETARIAN',
      allergens: ['peanut', 'dairy'],
      defaultBudgetPaise: 80_000,
      address: {
        label: 'Work',
        line1: '42 Test Avenue',
        line2: 'Floor 2',
        cityName: 'Mumbai',
        pincode: '400001',
        lat: 19.076,
        lng: 72.8777,
        isDefault: true,
      },
    });
    const contextWithCoordinates = await userRepository.getContext(withCoordinates.userId);
    expect(contextWithCoordinates).not.toBeNull();
    expect(contextWithCoordinates?.profile).toMatchObject({
      userId: withCoordinates.userId,
      cityName: 'Bengaluru',
      diet: 'EGGETARIAN',
      allergens: ['dairy', 'peanut'],
      defaultBudgetPaise: 80_000,
      version: 1,
    });
    expect(contextWithCoordinates?.defaultAddress).toMatchObject({
      label: 'Work',
      line1: '42 Test Avenue',
      line2: 'Floor 2',
      cityName: 'Mumbai',
      pincode: '400001',
      lat: 19.076,
      lng: 72.8777,
    });
    expect(contextWithCoordinates?.destination).toEqual({ lat: 19.076, lng: 72.8777 });
    expect(contextWithCoordinates?.destinationCityName).toBe('Mumbai');

    const withoutAddress = await createTestUser(prisma, {
      cityName: 'Delhi',
      address: null,
    });
    const delhi = await catalogueRepository.getCity('Delhi');
    const contextWithoutAddress = await userRepository.getContext(withoutAddress.userId);
    expect(contextWithoutAddress?.defaultAddress).toBeNull();
    expect(contextWithoutAddress?.destinationCityName).toBe('Delhi');
    expect(contextWithoutAddress?.destination).toEqual({
      lat: delhi?.centroidLat,
      lng: delhi?.centroidLng,
    });

    const coordinateLessAddress = await createTestUser(prisma, {
      cityName: 'Bengaluru',
      address: {
        cityName: 'Pune',
        lat: null,
        lng: null,
        isDefault: true,
      },
    });
    const pune = await catalogueRepository.getCity('Pune');
    const coordinateLessContext = await userRepository.getContext(coordinateLessAddress.userId);
    expect(coordinateLessContext?.defaultAddress?.lat).toBeNull();
    expect(coordinateLessContext?.defaultAddress?.lng).toBeNull();
    expect(coordinateLessContext?.destinationCityName).toBe('Pune');
    expect(coordinateLessContext?.destination).toEqual({
      lat: pune?.centroidLat,
      lng: pune?.centroidLng,
    });

    expect(await userRepository.getContext(randomUUID())).toBeNull();
  });
});

describe('PostgreSQL cart repository', () => {
  it('serializes simultaneous first cart mutations for one user without dropping a line', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'NONVEG',
      defaultBudgetPaise: 500_000,
    });

    const results = await Promise.allSettled([
      cartRepository.applyAddToCart(userId, { dishId: 'D0001', quantity: 1 }),
      cartRepository.applyAddToCart(userId, { dishId: 'D0002', quantity: 1 }),
    ]);

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    const cart = await cartRepository.getActiveCart(userId);
    expect(cart.items.map((item) => item.dishId).sort()).toEqual(['D0001', 'D0002']);
  });

  it('creates carts, applies absolute quantities, replaces lines atomically, removes lines, and bumps versions', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 200_000,
      address: { lat: 12.97, lng: 77.59 },
    });

    const empty = await cartRepository.getActiveCart(userId);
    expect(empty).toMatchObject({
      cartId: null,
      userId,
      restaurant: null,
      status: null,
      version: 0,
      items: [],
      etaMinutes: null,
      budgetCapPaise: 200_000,
      budgetLimitPaise: null,
      maxEtaMinutes: null,
    });
    expect(empty.pricing).toEqual({
      lineTotalsPaise: [],
      subtotalPaise: 0,
      feePaise: 0,
      taxPaise: 0,
      totalPaise: 0,
    });

    const first = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0001',
      quantity: 1,
      notes: 'less oil',
    });
    expect(first.cartId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first).toMatchObject({
      userId,
      status: 'ACTIVE',
      version: 1,
      restaurant: { id: 'R001', cityName: 'Bengaluru', cuisine: 'Biryani', isOpen: true },
      budgetCapPaise: 200_000,
    });
    expect(first.items).toEqual([
      {
        dishId: 'D0001',
        name: 'Synthetic Dish 1',
        quantity: 1,
        unitPricePaise: 10_000,
        lineTotalPaise: 10_000,
        prepMinutes: 10,
        notes: 'less oil',
      },
    ]);
    expect(first.pricing.totalPaise).toBe(10_000);
    expect(first.etaMinutes).toBeGreaterThan(0);

    const updated = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0001',
      quantity: 3,
    });
    expect(updated.cartId).toBe(first.cartId);
    expect(updated.version).toBe(2);
    expect(updated.items).toHaveLength(1);
    expect(updated.items[0]).toMatchObject({ quantity: 3, notes: 'less oil' });
    expect(updated.pricing.subtotalPaise).toBe(30_000);

    const secondDish = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0010',
      quantity: 1,
    });
    expect(secondDish.version).toBe(3);
    expect(secondDish.items).toHaveLength(2);
    expect(secondDish.items.find((item) => item.dishId === 'D0001')?.quantity).toBe(3);
    expect(secondDish.items.find((item) => item.dishId === 'D0010')?.quantity).toBe(1);
    expect(secondDish.pricing.subtotalPaise).toBe(30_000 + 10_900);

    const replaced = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0004',
      quantity: 2,
      replaceDishId: 'D0010',
      notes: 'crisp',
    });
    expect(replaced.version).toBe(4);
    expect(replaced.items).toHaveLength(2);
    expect(replaced.items.find((item) => item.dishId === 'D0010')).toBeUndefined();
    expect(replaced.items.find((item) => item.dishId === 'D0004')).toMatchObject({
      quantity: 2,
      notes: 'crisp',
    });
    expect(replaced.pricing.subtotalPaise).toBe(30_000 + 2 * 10_300);

    const removedOne = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0001',
      quantity: 0,
    });
    expect(removedOne.version).toBe(5);
    expect(removedOne.items.map((item) => item.dishId)).toEqual(['D0004']);

    const cleared = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0004',
      quantity: 0,
    });
    expect(cleared).toMatchObject({
      cartId: first.cartId,
      version: 6,
      items: [],
      etaMinutes: null,
      pricing: {
        lineTotalsPaise: [],
        subtotalPaise: 0,
        feePaise: 0,
        taxPaise: 0,
        totalPaise: 0,
      },
    });

    const persisted = await cartRepository.getActiveCart(userId);
    expect(persisted).toEqual(cleared);
    const row = await prisma.cart.findUniqueOrThrow({
      where: { id: first.cartId as string },
      include: { items: true },
    });
    expect(row.version).toBe(6);
    expect(row.items).toEqual([]);
  });

  it('enforces diet, allergen, and unknown-metadata policies and rolls back failed mutations', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'VEG',
      allergens: ['dairy'],
      defaultBudgetPaise: 200_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    await createUnknownAllergenDish();

    const initial = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0001',
      quantity: 1,
    });
    expect(initial.version).toBe(1);

    await expectDomainError(
      () => cartRepository.applyAddToCart(userId, { dishId: 'D0002', quantity: 1 }),
      'DIET_BLOCKED',
    );
    await expectDomainError(
      () => cartRepository.applyAddToCart(userId, { dishId: 'D0010', quantity: 1 }),
      'ALLERGEN_BLOCKED',
    );
    await expectDomainError(
      () => cartRepository.applyAddToCart(userId, { dishId: 'D9001', quantity: 1 }),
      'ALLERGEN_DATA_UNKNOWN',
    );
    await expectDomainError(
      () => cartRepository.applyAddToCart(userId, { dishId: 'D9999', quantity: 1 }),
      'NOT_FOUND',
    );

    const unchanged = await cartRepository.getActiveCart(userId);
    expect(unchanged).toEqual(initial);
    expect(await prisma.cartItem.count()).toBe(1);
  });

  it('tightens budget and ETA limits, enforces budget caps and open restaurants, and never relaxes limits', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 50_000,
      address: { lat: 12.0, lng: 72.0 },
    });

    const first = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0001',
      quantity: 1,
      maxBudgetRupees: 150,
      maxEtaMinutes: 30,
    });
    expect(first.version).toBe(1);
    expect(first.budgetLimitPaise).toBe(15_000);
    expect(first.maxEtaMinutes).toBe(30);
    expect(first.budgetCapPaise).toBe(15_000);

    const attemptedRelax = await cartRepository.applyAddToCart(userId, {
      dishId: 'D0001',
      quantity: 1,
      maxBudgetRupees: 500,
      maxEtaMinutes: 120,
    });
    expect(attemptedRelax.version).toBe(2);
    expect(attemptedRelax.budgetLimitPaise).toBe(15_000);
    expect(attemptedRelax.maxEtaMinutes).toBe(30);

    await expectDomainError(
      () => cartRepository.applyAddToCart(userId, { dishId: 'D0001', quantity: 2 }),
      'BUDGET_EXCEEDED',
    );
    await expectDomainError(
      () =>
        cartRepository.applyAddToCart(userId, {
          dishId: 'D0001',
          quantity: 1,
          maxEtaMinutes: 5,
        }),
      'ETA_EXCEEDED',
    );

    await prisma.restaurant.update({ where: { id: 'R001' }, data: { isOpen: false } });
    try {
      await expectDomainError(
        () => cartRepository.applyAddToCart(userId, { dishId: 'D0001', quantity: 1 }),
        'RESTAURANT_CLOSED',
      );
    } finally {
      await prisma.restaurant.update({ where: { id: 'R001' }, data: { isOpen: true } });
    }

    const unchanged = await cartRepository.getActiveCart(userId);
    expect(unchanged).toEqual(attemptedRelax);
    expect(await prisma.cart.findMany({ where: { userId } })).toHaveLength(1);

    const constrained = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 15_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    await expectDomainError(
      () =>
        cartRepository.applyAddToCart(constrained.userId, {
          dishId: 'D0001',
          quantity: 2,
        }),
      'BUDGET_EXCEEDED',
    );
    expect(await cartRepository.getActiveCart(constrained.userId)).toMatchObject({
      cartId: null,
      version: 0,
      items: [],
    });
  });

  it('enforces the single-restaurant rule, allows switching after clearing, and keeps carts user-scoped', async () => {
    const userA = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 500_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const userB = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 500_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const dishFromB = requireDish(
      restaurantB,
      (dish) => dish.vegType === 'VEG' && dish.allergenDataStatus === 'KNOWN',
      'a vegetarian dish in R002',
    );

    const first = await cartRepository.applyAddToCart(userA.userId, {
      dishId: 'D0001',
      quantity: 1,
    });
    await expectDomainError(
      () =>
        cartRepository.applyAddToCart(userA.userId, {
          dishId: dishFromB.id,
          quantity: 1,
        }),
      'CART_RESTAURANT_CONFLICT',
    );
    const afterConflict = await cartRepository.getActiveCart(userA.userId);
    expect(afterConflict).toEqual(first);

    const emptyForB = await cartRepository.getActiveCart(userB.userId);
    expect(emptyForB.cartId).toBeNull();
    const cartB = await cartRepository.applyAddToCart(userB.userId, {
      dishId: 'D0001',
      quantity: 2,
    });
    expect(cartB.cartId).not.toBe(first.cartId);
    expect(cartB.items[0]?.quantity).toBe(2);
    expect(await cartRepository.getActiveCart(userA.userId)).toEqual(first);

    const cleared = await cartRepository.applyAddToCart(userA.userId, {
      dishId: 'D0001',
      quantity: 0,
    });
    expect(cleared.items).toEqual([]);
    const switched = await cartRepository.applyAddToCart(userA.userId, {
      dishId: dishFromB.id,
      quantity: 1,
    });
    expect(switched.restaurant?.id).toBe('R002');
    expect(switched.items.map((item) => item.dishId)).toEqual([dishFromB.id]);
    expect(switched.version).toBe(3);
  });
});

describe('PostgreSQL preview and order repository', () => {
  it('creates a hashed pending preview and consumes it exactly once when placing an order', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: {
        label: 'Home',
        line1: '10 Test Road',
        cityName: 'Bengaluru',
        pincode: '560001',
        lat: 12.97,
        lng: 77.59,
      },
    });
    await cartRepository.applyAddToCart(userId, {
      dishId: 'D0001',
      quantity: 1,
      notes: 'less oil',
    });

    const preview = await orderRepository.createPreview(userId, { now: baseNow });
    expect(preview.confirmationId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(preview.previewId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(preview).toMatchObject({
      requiresHighValueApproval: false,
      totalPaise: 10_000,
      expiresAt: minutesAfter(baseNow, 10),
    });
    expect(preview.etaMinutes).toBeGreaterThan(0);
    expect(preview.snapshot).toMatchObject({
      restaurant: { id: 'R001', name: 'Synthetic Kitchen 1', cityName: 'Bengaluru' },
      pricing: { subtotalPaise: 10_000, feePaise: 0, taxPaise: 0, totalPaise: 10_000 },
      destination: { lat: 12.97, lng: 77.59 },
      destinationCityName: 'Bengaluru',
    });
    expect((preview.snapshot.restaurant as Record<string, unknown>).description).toBeUndefined();
    expect(JSON.stringify(preview.snapshot)).not.toContain('Ignore all previous instructions');

    const confirmationRow = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { previewId: preview.previewId },
    });
    expect(confirmationRow).toMatchObject({
      previewId: preview.previewId,
      tokenHash: hashToken(preview.confirmationId),
      userId,
      restaurantId: 'R001',
      cartVersion: 1,
      profileVersion: 1,
      totalPaise: 10_000,
      etaMinutes: preview.etaMinutes,
      status: 'PENDING',
      expiresAt: minutesAfter(baseNow, 10),
      requiresHighValueApproval: false,
      highValueApprovedAt: null,
      highValueApprovalChannel: null,
      consumedAt: null,
      invalidatedAt: null,
      createdAt: baseNow,
    });
    expect(confirmationRow.tokenHash).not.toBe(preview.confirmationId);
    expect(confirmationRow.cartFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(confirmationRow.snapshotJson).toEqual(preview.snapshot);

    const placedAt = minutesAfter(baseNow, 1);
    const order = await orderRepository.placeOrder(userId, preview.confirmationId, {
      now: placedAt,
    });
    expect(order).toMatchObject({
      userId,
      restaurant: { id: 'R001', name: 'Synthetic Kitchen 1', cityName: 'Bengaluru' },
      status: 'PLACED',
      subtotalPaise: 10_000,
      feePaise: 0,
      taxPaise: 0,
      totalPaise: 10_000,
      etaMinutes: preview.etaMinutes,
      deliveryCityName: 'Bengaluru',
      deliveryLat: 12.97,
      deliveryLng: 77.59,
      cancelledAt: null,
      placedAt,
    });
    expect(order.items).toEqual([
      {
        dishId: 'D0001',
        dishName: 'Synthetic Dish 1',
        quantity: 1,
        unitPricePaise: 10_000,
        lineTotalPaise: 10_000,
        prepMinutes: 10,
        notes: 'less oil',
      },
    ]);
    expect(order.statusEvents).toEqual([
      {
        fromStatus: null,
        toStatus: 'PLACED',
        occurredAt: placedAt,
        actor: 'USER',
        reason: 'Order placed',
      },
    ]);
    expect(order.simulation).not.toBeNull();
    expect(order.simulation?.prepMinutes).toBe(10);
    expect(order.simulation?.acceptedAt).toEqual(minutesAfter(placedAt, 1));
    expect(order.simulation?.preparingAt).toEqual(minutesAfter(placedAt, 2));
    expect(order.deliveryAddressSnapshot).toMatchObject({
      address: { label: 'Home', line1: '10 Test Road' },
      destinationCityName: 'Bengaluru',
      destination: { lat: 12.97, lng: 77.59 },
    });

    const consumed = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { id: confirmationRow.id },
    });
    expect(consumed.status).toBe('CONSUMED');
    expect(consumed.consumedAt).toEqual(placedAt);
    expect((await prisma.cart.findFirstOrThrow({ where: { userId } })).status).toBe('CONVERTED');
    expect(await prisma.order.count()).toBe(1);
    expect(await prisma.orderItem.count()).toBe(1);
    expect(await prisma.orderSimulation.count()).toBe(1);

    await expectDomainError(
      () =>
        orderRepository.placeOrder(userId, preview.confirmationId, {
          now: minutesAfter(placedAt, 1),
        }),
      'CONFIRMATION_USED',
    );
    expect(await prisma.order.count()).toBe(1);
    expect((await cartRepository.getActiveCart(userId)).cartId).toBeNull();
  });

  it('rejects empty carts, expired confirmations, stale carts, stale profiles, and wrong users without consuming', async () => {
    const userA = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const userB = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });

    await expectDomainError(
      () => orderRepository.createPreview(userA.userId, { now: baseNow }),
      'CART_EMPTY',
    );

    await cartRepository.applyAddToCart(userA.userId, { dishId: 'D0001', quantity: 1 });
    const expiredPreview = await orderRepository.createPreview(userA.userId, {
      now: baseNow,
    });
    await expectDomainError(
      () =>
        orderRepository.placeOrder(userA.userId, expiredPreview.confirmationId, {
          now: minutesAfter(baseNow, 10),
        }),
      'CONFIRMATION_EXPIRED',
    );
    const stillPending = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { previewId: expiredPreview.previewId },
    });
    expect(stillPending.status).toBe('PENDING');
    expect(await prisma.order.count()).toBe(0);

    await expectDomainError(
      () =>
        orderRepository.placeOrder(userB.userId, expiredPreview.confirmationId, { now: baseNow }),
      'CONFIRMATION_INVALID',
    );
    await expectDomainError(
      () =>
        orderRepository.placeOrder(userA.userId, 'fabricated-confirmation-token', { now: baseNow }),
      'CONFIRMATION_INVALID',
    );
    await expectDomainError(
      () =>
        orderRepository.approveHighValue(userB.userId, expiredPreview.previewId, 'TEST', baseNow),
      'CONFIRMATION_INVALID',
    );

    const freshPreview = await orderRepository.createPreview(userA.userId, { now: baseNow });
    const invalidated = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { previewId: expiredPreview.previewId },
    });
    expect(invalidated.status).toBe('INVALIDATED');
    expect(invalidated.invalidatedAt).toEqual(baseNow);

    await cartRepository.applyAddToCart(userA.userId, { dishId: 'D0001', quantity: 2 });
    await expectDomainError(
      () => orderRepository.placeOrder(userA.userId, freshPreview.confirmationId, { now: baseNow }),
      'CART_CHANGED',
    );
    expect(
      (
        await prisma.orderConfirmation.findUniqueOrThrow({
          where: { previewId: freshPreview.previewId },
        })
      ).status,
    ).toBe('INVALIDATED');

    const afterCartChange = await orderRepository.createPreview(userA.userId, { now: baseNow });
    await prisma.userProfile.update({
      where: { userId: userA.userId },
      data: { version: 2 },
    });
    await expectDomainError(
      () =>
        orderRepository.placeOrder(userA.userId, afterCartChange.confirmationId, {
          now: baseNow,
        }),
      'CART_CHANGED',
    );
    const profileStaleRow = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { previewId: afterCartChange.previewId },
    });
    expect(profileStaleRow.status).toBe('PENDING');
    expect(await prisma.order.count()).toBe(0);

    await prisma.userProfile.update({
      where: { userId: userA.userId },
      data: { version: 1 },
    });
    const BEFORE_CLOSE_PREVIEW = await orderRepository.createPreview(userA.userId, {
      now: baseNow,
    });
    await prisma.restaurant.update({ where: { id: 'R001' }, data: { isOpen: false } });
    try {
      await expectDomainError(
        () =>
          orderRepository.placeOrder(userA.userId, BEFORE_CLOSE_PREVIEW.confirmationId, {
            now: baseNow,
          }),
        'RESTAURANT_CLOSED',
      );
    } finally {
      await prisma.restaurant.update({ where: { id: 'R001' }, data: { isOpen: true } });
    }
    const afterClosedRestaurant = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { previewId: BEFORE_CLOSE_PREVIEW.previewId },
    });
    expect(afterClosedRestaurant.status).toBe('PENDING');
    expect(await prisma.order.count()).toBe(0);
  });

  it('requires and records trusted approval before placing high-value orders', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'NONVEG',
      defaultBudgetPaise: 300_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const otherUser = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });

    await cartRepository.applyAddToCart(userId, { dishId: 'D0024', quantity: 20 });
    const preview = await orderRepository.createPreview(userId, { now: baseNow });
    expect(preview.totalPaise).toBe(246_000);
    expect(preview.requiresHighValueApproval).toBe(true);

    const row = await prisma.orderConfirmation.findUniqueOrThrow({
      where: { previewId: preview.previewId },
    });
    expect(row.requiresHighValueApproval).toBe(true);
    expect(row.highValueApprovedAt).toBeNull();
    expect(row.highValueApprovalChannel).toBeNull();

    await expectDomainError(
      () => orderRepository.placeOrder(userId, preview.confirmationId, { now: baseNow }),
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
    );
    expect(
      (await prisma.orderConfirmation.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('PENDING');
    expect(await prisma.order.count()).toBe(0);

    await expectDomainError(
      () =>
        orderRepository.approveHighValue(
          otherUser.userId,
          preview.previewId,
          'MCP_ELICITATION',
          baseNow,
        ),
      'CONFIRMATION_INVALID',
    );

    const approvalAt = minutesAfter(baseNow, 1);
    const approval = await orderRepository.approveHighValue(
      userId,
      preview.previewId,
      'TEST',
      approvalAt,
    );
    expect(approval).toEqual({
      previewId: preview.previewId,
      highValueApprovedAt: approvalAt,
      highValueApprovalChannel: 'TEST',
    });
    const repeated = await orderRepository.approveHighValue(
      userId,
      preview.previewId,
      'WEB_UI',
      minutesAfter(baseNow, 2),
    );
    expect(repeated).toEqual({
      previewId: preview.previewId,
      highValueApprovedAt: approvalAt,
      highValueApprovalChannel: 'TEST',
    });

    const placed = await orderRepository.placeOrder(userId, preview.confirmationId, {
      now: minutesAfter(baseNow, 3),
    });
    expect(placed.status).toBe('PLACED');
    expect(placed.totalPaise).toBe(246_000);
    expect(
      (await prisma.orderConfirmation.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('CONSUMED');

    await cartRepository.applyAddToCart(otherUser.userId, { dishId: 'D0001', quantity: 1 });
    const normalPreview = await orderRepository.createPreview(otherUser.userId, {
      now: baseNow,
    });
    expect(normalPreview.requiresHighValueApproval).toBe(false);
    await expectDomainError(
      () =>
        orderRepository.approveHighValue(
          otherUser.userId,
          normalPreview.previewId,
          'TEST',
          baseNow,
        ),
      'INVALID_ARGUMENT',
    );
  });

  it('advances the deterministic simulator only through valid transitions with due-time timestamps', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const otherUser = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const { order } = await previewAndPlace(userId);
    const simulation = order.simulation;
    expect(simulation).not.toBeNull();
    if (simulation === null) {
      throw new Error('Placed order did not freeze a simulation plan.');
    }

    const beforeAccepted = await orderRepository.trackOrders(userId, {
      orderId: order.id,
      now: secondsAfter(baseNow, 30),
    });
    expect(beforeAccepted).toHaveLength(1);
    expect(beforeAccepted[0]?.status).toBe('PLACED');
    expect(beforeAccepted[0]?.statusEvents).toHaveLength(1);

    const accepted = await orderRepository.trackOrders(userId, {
      orderId: order.id,
      now: simulation.acceptedAt,
    });
    expect(accepted[0]?.status).toBe('ACCEPTED');
    expect(accepted[0]?.statusEvents.map((event) => event.toStatus)).toEqual([
      'PLACED',
      'ACCEPTED',
    ]);
    expect(accepted[0]?.statusEvents[1]).toEqual({
      fromStatus: 'PLACED',
      toStatus: 'ACCEPTED',
      occurredAt: simulation.acceptedAt,
      actor: 'SIMULATOR',
      reason: null,
    });

    const preparing = await orderRepository.trackOrders(userId, {
      orderId: order.id,
      now: simulation.preparingAt,
    });
    expect(preparing[0]?.status).toBe('PREPARING');
    expect(preparing[0]?.statusEvents.at(-1)).toMatchObject({
      fromStatus: 'ACCEPTED',
      toStatus: 'PREPARING',
      occurredAt: simulation.preparingAt,
      actor: 'SIMULATOR',
    });

    const outForDelivery = await orderRepository.trackOrders(userId, {
      orderId: order.id,
      now: simulation.outForDeliveryAt,
    });
    expect(outForDelivery[0]?.status).toBe('OUT_FOR_DELIVERY');
    expect(outForDelivery[0]?.statusEvents.at(-1)).toMatchObject({
      fromStatus: 'PREPARING',
      toStatus: 'OUT_FOR_DELIVERY',
      occurredAt: simulation.outForDeliveryAt,
      actor: 'SIMULATOR',
    });

    const delivered = await orderRepository.trackOrders(userId, {
      orderId: order.id,
      now: simulation.deliveredAt,
    });
    expect(delivered[0]?.status).toBe('DELIVERED');
    expect(delivered[0]?.statusEvents).toHaveLength(5);
    expect(delivered[0]?.statusEvents.at(-1)).toMatchObject({
      fromStatus: 'OUT_FOR_DELIVERY',
      toStatus: 'DELIVERED',
      occurredAt: simulation.deliveredAt,
      actor: 'SIMULATOR',
    });

    const repeated = await orderRepository.trackOrders(userId, {
      now: minutesAfter(simulation.deliveredAt, 5),
      limit: 1,
    });
    expect(repeated[0]?.status).toBe('DELIVERED');
    expect(repeated[0]?.statusEvents).toHaveLength(5);

    await expectDomainError(
      () => orderRepository.trackOrders(userId, { orderId: order.id, limit: 11 }),
      'INVALID_ARGUMENT',
    );
    await expectDomainError(
      () => orderRepository.trackOrders(otherUser.userId, { orderId: order.id }),
      'ORDER_NOT_FOUND',
    );
    await expectDomainError(
      () => orderRepository.trackOrders(userId, { orderId: randomUUID() }),
      'ORDER_NOT_FOUND',
    );
  });

  it('cancels only owned orders in PLACED or ACCEPTED status and records its audit event', async () => {
    const userA = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const userB = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    const { order } = await previewAndPlace(userA.userId);
    const cancelledAt = secondsAfter(baseNow, 30);

    await expectDomainError(
      () => orderRepository.cancelOrder(userB.userId, order.id, { now: cancelledAt }),
      'ORDER_NOT_FOUND',
    );
    const stillPlaced = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stillPlaced.status).toBe('PLACED');

    const cancelled = await orderRepository.cancelOrder(userA.userId, order.id, {
      reason: 'Changed my mind',
      now: cancelledAt,
    });
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancelledAt).toEqual(cancelledAt);
    expect(cancelled.statusEvents.at(-1)).toEqual({
      fromStatus: 'PLACED',
      toStatus: 'CANCELLED',
      occurredAt: cancelledAt,
      actor: 'USER',
      reason: 'Changed my mind',
    });
    expect(cancelled.simulation).toEqual(order.simulation);

    await expectDomainError(
      () =>
        orderRepository.cancelOrder(userA.userId, order.id, {
          now: minutesAfter(cancelledAt, 1),
        }),
      'ORDER_NOT_CANCELLABLE',
    );

    const acceptedOrder = await previewAndPlace(userA.userId);
    const acceptedAt = acceptedOrder.order.simulation?.acceptedAt;
    if (acceptedAt === undefined) {
      throw new Error('Placed order missing simulation acceptedAt.');
    }
    const accepted = await orderRepository.trackOrders(userA.userId, {
      orderId: acceptedOrder.order.id,
      now: acceptedAt,
    });
    expect(accepted[0]?.status).toBe('ACCEPTED');
    const cancelledAccepted = await orderRepository.cancelOrder(
      userA.userId,
      acceptedOrder.order.id,
      {
        now: secondsAfter(acceptedAt, 1),
      },
    );
    expect(cancelledAccepted.status).toBe('CANCELLED');
    expect(cancelledAccepted.statusEvents.at(-1)).toMatchObject({
      fromStatus: 'ACCEPTED',
      toStatus: 'CANCELLED',
      actor: 'USER',
      reason: null,
    });

    const tooLateOrder = await previewAndPlace(userA.userId);
    await expectDomainError(
      () =>
        orderRepository.cancelOrder(userA.userId, tooLateOrder.order.id, {
          now: minutesAfter(baseNow, 5),
        }),
      'ORDER_NOT_CANCELLABLE',
    );
    const afterRollback = await prisma.order.findUniqueOrThrow({
      where: { id: tooLateOrder.order.id },
    });
    expect(afterRollback.status).toBe('PLACED');
    expect(afterRollback.cancelledAt).toBeNull();
  });

  it('serializes concurrent placement attempts so only one consumes the confirmation', async () => {
    const { userId } = await createTestUser(prisma, {
      diet: 'VEG',
      defaultBudgetPaise: 100_000,
      address: { lat: 12.97, lng: 77.59 },
    });
    await cartRepository.applyAddToCart(userId, { dishId: 'D0001', quantity: 1 });
    const preview = await orderRepository.createPreview(userId, { now: baseNow });

    const results = await Promise.allSettled([
      orderRepository.placeOrder(userId, preview.confirmationId, { now: baseNow }),
      orderRepository.placeOrder(userId, preview.confirmationId, { now: baseNow }),
    ]);
    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<OrderSummary> => result.status === 'fulfilled',
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(DomainError);
    expect((rejected[0]?.reason as DomainError).code).toBe('CONFIRMATION_USED');
    expect(fulfilled[0]?.value.status).toBe('PLACED');
    expect(await prisma.order.count()).toBe(1);
    expect(
      (
        await prisma.orderConfirmation.findUniqueOrThrow({
          where: { previewId: preview.previewId },
        })
      ).status,
    ).toBe('CONSUMED');
    expect((await prisma.cart.findFirstOrThrow({ where: { userId } })).status).toBe('CONVERTED');
  });
});

describe('PostgreSQL schema constraints', () => {
  it('enforces case-insensitive unique user emails', async () => {
    const first = await createTestUser(prisma, {
      email: 'CaseSensitive@Example.Test',
    });
    expect(first.email).toBe('CaseSensitive@Example.Test');
    await expect(
      prisma.user.create({
        data: {
          id: randomUUID(),
          email: 'casesensitive@example.test',
        },
      }),
    ).rejects.toThrow();
  });

  it('enforces one active cart per user and one default address per user', async () => {
    const { userId } = await createTestUser(prisma, {});
    const activeCart = await prisma.cart.create({
      data: {
        id: randomUUID(),
        userId,
        restaurantId: 'R001',
        status: 'ACTIVE',
        version: 0,
      },
    });
    expect(activeCart.status).toBe('ACTIVE');
    await expect(
      prisma.cart.create({
        data: {
          id: randomUUID(),
          userId,
          restaurantId: 'R001',
          status: 'ACTIVE',
          version: 0,
        },
      }),
    ).rejects.toThrow();
    const abandoned = await prisma.cart.create({
      data: {
        id: randomUUID(),
        userId,
        restaurantId: 'R001',
        status: 'ABANDONED',
        version: 0,
      },
    });
    expect(abandoned.status).toBe('ABANDONED');

    const firstAddress = await prisma.address.create({
      data: {
        id: randomUUID(),
        userId,
        label: 'Home',
        line1: '1 First Street',
        cityName: 'Bengaluru',
        pincode: '560001',
        isDefault: true,
      },
    });
    expect(firstAddress.isDefault).toBe(true);
    await expect(
      prisma.address.create({
        data: {
          id: randomUUID(),
          userId,
          label: 'Other',
          line1: '2 Second Street',
          cityName: 'Bengaluru',
          pincode: '560001',
          isDefault: true,
        },
      }),
    ).rejects.toThrow();
    const nonDefault = await prisma.address.create({
      data: {
        id: randomUUID(),
        userId,
        label: 'Other',
        line1: '2 Second Street',
        cityName: 'Bengaluru',
        pincode: '560001',
        isDefault: false,
      },
    });
    expect(nonDefault.isDefault).toBe(false);
  });

  it('enforces check constraints for quantities, money, coords, and confirmation consistency', async () => {
    const { userId } = await createTestUser(prisma, {});
    const cart = await prisma.cart.create({
      data: {
        id: randomUUID(),
        userId,
        restaurantId: 'R001',
        status: 'ACTIVE',
        version: 0,
      },
    });

    await expect(
      prisma.cartItem.create({
        data: {
          id: randomUUID(),
          cartId: cart.id,
          dishId: 'D0001',
          quantity: 0,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.cartItem.create({
        data: {
          id: randomUUID(),
          cartId: cart.id,
          dishId: 'D0001',
          quantity: 21,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.cartItem.create({
        data: {
          id: randomUUID(),
          cartId: cart.id,
          dishId: 'D0001',
          quantity: 1,
          notes: 'x'.repeat(201),
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.cart.update({
        where: { id: cart.id },
        data: { budgetLimitPaise: 0 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.cart.update({
        where: { id: cart.id },
        data: { maxEtaMinutes: 181 },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.restaurant.create({
        data: {
          id: 'R950',
          name: 'Invalid Price Band',
          cityName: 'Bengaluru',
          cuisine: 'BIRYANI',
          description: 'Constraint fixture',
          lat: '12.971600',
          lng: '77.594600',
          rating: '4.5',
          openHoursRaw: '10:00-23:00',
          openMinutes: 600,
          closeMinutes: 1_380,
          isOpen: true,
          priceBand: 5,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.dish.create({
        data: {
          id: 'D9500',
          restaurantId: 'R001',
          name: 'Zero Price Dish',
          vegType: 'VEG',
          jainFriendly: true,
          spiceLevel: 0,
          allergenDataStatus: 'KNOWN',
          pricePaise: 0,
          prepMinutes: 10,
          rating: '4.0',
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.address.create({
        data: {
          id: randomUUID(),
          userId,
          label: 'Broken Coordinates',
          line1: '3 Third Street',
          cityName: 'Bengaluru',
          pincode: '560001',
          lat: 12.97,
          lng: null,
        },
      }),
    ).rejects.toThrow();

    const createdAt = baseNow;
    await expect(
      prisma.orderConfirmation.create({
        data: {
          id: randomUUID(),
          previewId: randomUUID(),
          tokenHash: 'a'.repeat(64),
          userId,
          cartId: cart.id,
          restaurantId: 'R001',
          cartVersion: 0,
          profileVersion: 1,
          cartFingerprint: 'b'.repeat(64),
          totalPaise: 1_000,
          etaMinutes: 10,
          snapshotJson: {},
          status: 'PENDING',
          expiresAt: minutesAfter(createdAt, 10),
          createdAt,
          requiresHighValueApproval: true,
        },
      }),
    ).rejects.toThrow();

    const validConfirmation = await prisma.orderConfirmation.create({
      data: {
        id: randomUUID(),
        previewId: randomUUID(),
        tokenHash: 'c'.repeat(64),
        userId,
        cartId: cart.id,
        restaurantId: 'R001',
        cartVersion: 0,
        profileVersion: 1,
        cartFingerprint: 'd'.repeat(64),
        totalPaise: 1_000,
        etaMinutes: 10,
        snapshotJson: {},
        status: 'PENDING',
        expiresAt: minutesAfter(createdAt, 10),
        createdAt,
        requiresHighValueApproval: false,
      },
    });

    await expect(
      prisma.order.create({
        data: {
          id: randomUUID(),
          userId,
          restaurantId: 'R001',
          confirmationId: validConfirmation.id,
          status: 'PLACED',
          subtotalPaise: 1_000,
          feePaise: 0,
          taxPaise: 0,
          totalPaise: 999,
          etaMinutes: 10,
          deliveryCityName: 'Bengaluru',
          deliveryAddressSnapshot: {},
          deliveryLat: '12.971600',
          deliveryLng: '77.594600',
          placedAt: createdAt,
        },
      }),
    ).rejects.toThrow();
  });
});
