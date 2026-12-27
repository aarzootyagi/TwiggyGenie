import {
  DomainError,
  applyAddToCart,
  type AddToCartInput,
  type CartDish,
  type CartRepository,
  type CartSnapshot,
  type CartState,
} from '@twiggy/domain';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  TRANSACTION_OPTIONS,
  buildCartSnapshot,
  emptyCartSnapshot,
  findActiveCartRow,
  loadDishMap,
  loadUserCommerceContext,
  lockActiveCart,
} from './commerce-helpers.js';

function assertDishIdSyntax(id: string, field: string): void {
  if (typeof id !== 'string' || !/^D\d{4}$/.test(id)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} must match D####.`, { field });
  }
}

export class PostgresCartRepository implements CartRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getActiveCart(userId: string): Promise<CartSnapshot> {
    const [context, cart] = await Promise.all([
      loadUserCommerceContext(this.prisma, userId),
      findActiveCartRow(this.prisma, userId),
    ]);
    if (context === null) {
      throw new DomainError('NOT_FOUND', 'User profile was not found.', { userId });
    }

    if (cart === null) {
      return emptyCartSnapshot(userId, context);
    }

    return buildCartSnapshot(this.prisma, userId, context, cart);
  }

  async applyAddToCart(userId: string, input: AddToCartInput): Promise<CartSnapshot> {
    assertDishIdSyntax(input.dishId, 'dishId');
    if (input.replaceDishId !== undefined) {
      assertDishIdSyntax(input.replaceDishId, 'replaceDishId');
    }

    return this.prisma.$transaction(async (tx) => {
      const context = await loadUserCommerceContext(tx, userId);
      if (context === null) {
        throw new DomainError('NOT_FOUND', 'User profile was not found.', { userId });
      }

      await lockActiveCart(tx, userId);
      const cartRow = await findActiveCartRow(tx, userId);

      const dishIds = [
        ...(cartRow?.items.map((item) => item.dishId) ?? []),
        input.dishId,
        ...(input.replaceDishId === undefined ? [] : [input.replaceDishId]),
      ];
      const dishMap: Map<string, CartDish> = await loadDishMap(tx, dishIds);

      let restaurantId: string;
      if (input.quantity === 0) {
        if (cartRow === null) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            'Quantity zero is only valid for an existing line.',
          );
        }
        restaurantId = cartRow.restaurantId;
      } else {
        const selectedDish = dishMap.get(input.dishId);
        if (selectedDish === undefined) {
          throw new DomainError('NOT_FOUND', 'Dish was not found.', {
            dishId: input.dishId,
          });
        }
        restaurantId = selectedDish.restaurantId;
      }

      const restaurantRow = await tx.restaurant.findUnique({
        where: { id: restaurantId },
        select: { id: true, cityName: true, isOpen: true, lat: true, lng: true },
      });
      if (restaurantRow === null) {
        throw new DomainError('NOT_FOUND', 'Restaurant was not found.', { restaurantId });
      }

      const cartState: CartState =
        cartRow === null
          ? {
              restaurantId: null,
              version: 0,
              items: [],
              budgetLimitPaise: null,
              maxEtaMinutes: null,
            }
          : {
              restaurantId: cartRow.restaurantId,
              version: cartRow.version,
              items: cartRow.items.map((item) => ({
                dishId: item.dishId,
                quantity: item.quantity,
                notes: item.notes,
              })),
              budgetLimitPaise: cartRow.budgetLimitPaise,
              maxEtaMinutes: cartRow.maxEtaMinutes,
            };

      const result = applyAddToCart({
        cart: cartState,
        input,
        profile: {
          deliveryCityName: context.destinationCityName,
          diet: context.profile.diet,
          allergens: context.profile.allergens,
          defaultBudgetPaise: context.profile.defaultBudgetPaise,
        },
        restaurant: {
          id: restaurantRow.id,
          cityName: restaurantRow.cityName,
          isOpen: restaurantRow.isOpen,
          lat: Number(restaurantRow.lat),
          lng: Number(restaurantRow.lng),
        },
        dishesById: dishMap,
        destination: context.destination,
        feePaise: 0,
        taxPaise: 0,
      });

      if (result.state.restaurantId === null) {
        throw new DomainError('INTERNAL_ERROR', 'Cart mutation did not resolve a restaurant.');
      }

      let cartId: string;
      if (cartRow === null) {
        const created = await tx.cart.create({
          data: {
            userId,
            restaurantId: result.state.restaurantId,
            status: 'ACTIVE',
            version: result.state.version,
            budgetLimitPaise: result.state.budgetLimitPaise,
            maxEtaMinutes: result.state.maxEtaMinutes,
          },
          select: { id: true },
        });
        cartId = created.id;
      } else {
        cartId = cartRow.id;
        await tx.cart.update({
          where: { id: cartId },
          data: {
            restaurantId: result.state.restaurantId,
            version: result.state.version,
            budgetLimitPaise: result.state.budgetLimitPaise,
            maxEtaMinutes: result.state.maxEtaMinutes,
          },
        });
        await tx.cartItem.deleteMany({ where: { cartId } });
      }

      if (result.state.items.length > 0) {
        await tx.cartItem.createMany({
          data: result.state.items.map((item) => ({
            cartId,
            dishId: item.dishId,
            quantity: item.quantity,
            notes: item.notes,
          })),
        });
      }

      if (cartRow !== null) {
        await tx.orderConfirmation.updateMany({
          where: { cartId, status: 'PENDING' },
          data: { status: 'INVALIDATED', invalidatedAt: new Date() },
        });
      }

      const persisted = await findActiveCartRow(tx, userId);
      if (persisted === null) {
        throw new DomainError('INTERNAL_ERROR', 'Cart could not be reloaded after mutation.');
      }
      return buildCartSnapshot(tx, userId, context, persisted);
    }, TRANSACTION_OPTIONS);
  }
}
