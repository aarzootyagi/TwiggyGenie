import {
  DomainError,
  calculatePricing,
  computeEtaMinutes,
  effectiveBudgetCap,
  type CartDish,
  type CartSnapshot,
  type UserCommerceContext,
} from '@twiggy/domain';
import type { Prisma } from '../generated/prisma/client.js';
import {
  CUISINE_TO_DOMAIN,
  mapAllergenRowsToDomain,
  mapDietToDomain,
  mapDishRow,
} from './mappings.js';

export type DbClient = Prisma.TransactionClient;

export type CartRowWithItems = Prisma.CartGetPayload<{ include: { items: true } }>;

export async function findActiveCartRow(
  client: DbClient,
  userId: string,
): Promise<CartRowWithItems | null> {
  return client.cart.findFirst({
    where: { userId, status: 'ACTIVE' },
    include: { items: { orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'asc' },
  });
}

export async function loadUserCommerceContext(
  client: DbClient,
  userId: string,
): Promise<UserCommerceContext | null> {
  const profile = await client.userProfile.findUnique({
    where: { userId },
    include: {
      city: true,
      user: {
        select: {
          addresses: {
            where: { isDefault: true },
            take: 1,
            include: { city: true },
          },
        },
      },
    },
  });

  if (profile === null) {
    return null;
  }

  const addressRow = profile.user.addresses[0] ?? null;
  const defaultAddress =
    addressRow === null
      ? null
      : {
          id: addressRow.id,
          label: addressRow.label,
          line1: addressRow.line1,
          line2: addressRow.line2,
          cityName: addressRow.cityName,
          pincode: addressRow.pincode,
          lat: addressRow.lat === null ? null : Number(addressRow.lat),
          lng: addressRow.lng === null ? null : Number(addressRow.lng),
        };

  const destination =
    defaultAddress !== null && defaultAddress.lat !== null && defaultAddress.lng !== null
      ? { lat: defaultAddress.lat, lng: defaultAddress.lng }
      : addressRow !== null
        ? { lat: Number(addressRow.city.centroidLat), lng: Number(addressRow.city.centroidLng) }
        : { lat: Number(profile.city.centroidLat), lng: Number(profile.city.centroidLng) };

  return {
    profile: {
      userId: profile.userId,
      name: profile.name,
      cityName: profile.cityName,
      diet: mapDietToDomain(profile.diet),
      allergens: mapAllergenRowsToDomain(profile.allergens.map((allergen) => ({ allergen }))),
      defaultBudgetPaise: profile.defaultBudgetPaise,
      maxSpiceLevel: profile.maxSpiceLevel,
      version: profile.version,
    },
    destination,
    destinationCityName: addressRow?.cityName ?? profile.cityName,
    defaultAddress,
  };
}

export async function loadDishMap(
  client: DbClient,
  dishIds: readonly string[],
): Promise<Map<string, CartDish>> {
  const uniqueIds = [...new Set(dishIds)];
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const rows = await client.dish.findMany({
    where: { id: { in: uniqueIds } },
    include: { allergens: true },
  });

  return new Map(rows.map((row) => [row.id, mapDishRow(row)]));
}

export function emptyCartSnapshot(userId: string, context: UserCommerceContext): CartSnapshot {
  return {
    cartId: null,
    userId,
    restaurant: null,
    status: null,
    version: 0,
    items: [],
    pricing: {
      lineTotalsPaise: [],
      subtotalPaise: 0,
      feePaise: 0,
      taxPaise: 0,
      totalPaise: 0,
    },
    etaMinutes: null,
    budgetCapPaise: context.profile.defaultBudgetPaise,
    budgetLimitPaise: null,
    maxEtaMinutes: null,
  };
}

export async function buildCartSnapshot(
  client: DbClient,
  userId: string,
  context: UserCommerceContext,
  cart: CartRowWithItems,
): Promise<CartSnapshot> {
  const [restaurant, dishMap] = await Promise.all([
    client.restaurant.findUnique({
      where: { id: cart.restaurantId },
      select: {
        id: true,
        name: true,
        cityName: true,
        cuisine: true,
        isOpen: true,
        lat: true,
        lng: true,
      },
    }),
    loadDishMap(
      client,
      cart.items.map((item) => item.dishId),
    ),
  ]);

  if (restaurant === null) {
    throw new DomainError('NOT_FOUND', 'Cart restaurant was not found.', {
      restaurantId: cart.restaurantId,
    });
  }

  const items = cart.items.map((item) => {
    const dish = dishMap.get(item.dishId);
    if (dish === undefined) {
      throw new DomainError('NOT_FOUND', 'Cart references a dish that was not found.', {
        dishId: item.dishId,
      });
    }

    return {
      dishId: item.dishId,
      name: dish.name,
      quantity: item.quantity,
      unitPricePaise: dish.pricePaise,
      lineTotalPaise: dish.pricePaise * item.quantity,
      prepMinutes: dish.prepMinutes,
      notes: item.notes,
    };
  });

  const pricing = calculatePricing(
    items.map((item) => ({ unitPricePaise: item.unitPricePaise, quantity: item.quantity })),
    { feePaise: 0, taxPaise: 0 },
  );

  const etaMinutes =
    items.length === 0
      ? null
      : computeEtaMinutes(
          { lat: Number(restaurant.lat), lng: Number(restaurant.lng) },
          context.destination,
          items.map((item) => item.prepMinutes),
        ).etaMinutes;

  return {
    cartId: cart.id,
    userId,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      cityName: restaurant.cityName,
      cuisine: CUISINE_TO_DOMAIN[restaurant.cuisine],
      isOpen: restaurant.isOpen,
    },
    status: cart.status,
    version: cart.version,
    items,
    pricing,
    etaMinutes,
    budgetCapPaise: effectiveBudgetCap(context.profile.defaultBudgetPaise, cart.budgetLimitPaise),
    budgetLimitPaise: cart.budgetLimitPaise,
    maxEtaMinutes: cart.maxEtaMinutes,
  };
}

export async function lockActiveCart(client: DbClient, userId: string): Promise<void> {
  // Lock the stable parent row first: when no active cart exists, a cart-row
  // lock cannot serialize concurrent first mutations for this user.
  await client.$queryRaw`
    SELECT "id" FROM "users"
    WHERE "id" = ${userId}::uuid
    FOR UPDATE
  `;
  await client.$queryRaw`
    SELECT "id" FROM "carts"
    WHERE "userId" = ${userId}::uuid AND "status" = 'ACTIVE'
    FOR UPDATE
  `;
}

export async function lockCartById(client: DbClient, cartId: string): Promise<void> {
  await client.$queryRaw`
    SELECT "id" FROM "carts"
    WHERE "id" = ${cartId}::uuid
    FOR UPDATE
  `;
}

export async function lockOrderById(client: DbClient, orderId: string): Promise<void> {
  await client.$queryRaw`
    SELECT "id" FROM "orders"
    WHERE "id" = ${orderId}::uuid
    FOR UPDATE
  `;
}

export const TRANSACTION_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;
