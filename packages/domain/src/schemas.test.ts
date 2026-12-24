import { describe, expect, it } from 'vitest';
import {
  addToCartInputSchema,
  cancelOrderInputSchema,
  evalTokenRequestSchema,
  getMenuInputSchema,
  placeOrderInputSchema,
  previewOrderInputSchema,
  searchRestaurantsInputSchema,
  trackOrderInputSchema,
  viewCartInputSchema,
} from './index.js';

describe('shared Zod input schemas', () => {
  it('validates restaurant search and menu filters strictly', () => {
    expect(
      searchRestaurantsInputSchema.parse({
        city: 'Delhi',
        cuisine: 'South Indian',
        query: 'dosa',
        minSpiceLevel: 0,
        maxSpiceLevel: 5,
        minRating: 4.2,
        maxDishPriceRupees: 300,
        maxBudgetRupees: 500,
        maxEtaMinutes: 30,
        limit: 20,
      }),
    ).toMatchObject({ city: 'Delhi', limit: 20 });
    expect(searchRestaurantsInputSchema.parse({})).toEqual({});

    expect(() => searchRestaurantsInputSchema.parse({ city: 'Unknown' })).toThrow();
    expect(() => searchRestaurantsInputSchema.parse({ cuisine: 'Biryani', extra: true })).toThrow();
    expect(() =>
      searchRestaurantsInputSchema.parse({ minSpiceLevel: 4, maxSpiceLevel: 2 }),
    ).toThrow();
    expect(() => searchRestaurantsInputSchema.parse({ limit: 21 })).toThrow();
    expect(() => searchRestaurantsInputSchema.parse({ maxBudgetRupees: 0 })).toThrow();

    expect(
      getMenuInputSchema.parse({
        restaurantId: 'R001',
        jainFriendly: true,
        maxEtaMinutes: 60,
        limit: 50,
      }),
    ).toEqual({
      restaurantId: 'R001',
      jainFriendly: true,
      maxEtaMinutes: 60,
      limit: 50,
    });
    expect(() => getMenuInputSchema.parse({ restaurantId: 'R1' })).toThrow();
    expect(() =>
      getMenuInputSchema.parse({ restaurantId: 'R001', minSpiceLevel: 5, maxSpiceLevel: 1 }),
    ).toThrow();
    expect(() => getMenuInputSchema.parse({ restaurantId: 'R001', limit: 51 })).toThrow();
  });

  it('validates cart edits including replacement and quantity bounds', () => {
    expect(
      addToCartInputSchema.parse({
        dishId: 'D0001',
        quantity: 20,
        notes: 'no onion',
        maxBudgetRupees: 500,
        maxEtaMinutes: 45,
      }),
    ).toEqual({
      dishId: 'D0001',
      quantity: 20,
      notes: 'no onion',
      maxBudgetRupees: 500,
      maxEtaMinutes: 45,
    });
    expect(
      addToCartInputSchema.parse({
        dishId: 'D0002',
        quantity: 2,
        replaceDishId: 'D0001',
      }),
    ).toEqual({ dishId: 'D0002', quantity: 2, replaceDishId: 'D0001' });
    expect(addToCartInputSchema.parse({ dishId: 'D0001', quantity: 0 })).toEqual({
      dishId: 'D0001',
      quantity: 0,
    });

    expect(() => addToCartInputSchema.parse({ dishId: 'D001', quantity: 1 })).toThrow();
    expect(() => addToCartInputSchema.parse({ dishId: 'D0001', quantity: 21 })).toThrow();
    expect(() => addToCartInputSchema.parse({ dishId: 'D0001', quantity: -1 })).toThrow();
    expect(() =>
      addToCartInputSchema.parse({ dishId: 'D0001', quantity: 1, notes: 'x'.repeat(201) }),
    ).toThrow();
    expect(() =>
      addToCartInputSchema.parse({
        dishId: 'D0001',
        quantity: 1,
        replaceDishId: 'D0001',
      }),
    ).toThrow();
    expect(() =>
      addToCartInputSchema.parse({
        dishId: 'D0001',
        quantity: 0,
        replaceDishId: 'D0002',
      }),
    ).toThrow();
    expect(() =>
      addToCartInputSchema.parse({ dishId: 'D0001', quantity: 1, extra: true }),
    ).toThrow();
    expect(() =>
      addToCartInputSchema.parse({ dishId: 'D0001', quantity: 1, maxEtaMinutes: 181 }),
    ).toThrow();
  });

  it('validates preview, view, placement, tracking, and cancellation inputs', () => {
    expect(previewOrderInputSchema.parse({})).toEqual({});
    expect(viewCartInputSchema.parse({})).toEqual({});
    expect(() => previewOrderInputSchema.parse({ userId: 'user-2' })).toThrow();
    expect(() => viewCartInputSchema.parse({ cartId: 'x' })).toThrow();

    expect(placeOrderInputSchema.parse({ confirmationId: 'a'.repeat(16) })).toEqual({
      confirmationId: 'a'.repeat(16),
    });
    expect(placeOrderInputSchema.parse({ confirmationId: 'a'.repeat(512) })).toEqual({
      confirmationId: 'a'.repeat(512),
    });
    expect(() => placeOrderInputSchema.parse({})).toThrow();
    expect(() => placeOrderInputSchema.parse({ confirmationId: 'short' })).toThrow();
    expect(() => placeOrderInputSchema.parse({ confirmationId: 'a'.repeat(513) })).toThrow();
    expect(() =>
      placeOrderInputSchema.parse({
        confirmationId: 'a'.repeat(16),
        totalPaise: 1,
      }),
    ).toThrow();

    const orderId = '11111111-1111-4111-8111-111111111111';
    expect(trackOrderInputSchema.parse({ orderId, limit: 10 })).toEqual({
      orderId,
      limit: 10,
    });
    expect(trackOrderInputSchema.parse({})).toEqual({});
    expect(() => trackOrderInputSchema.parse({ limit: 11 })).toThrow();
    expect(() => trackOrderInputSchema.parse({ orderId: 'not-a-uuid' })).toThrow();

    expect(cancelOrderInputSchema.parse({ orderId, reason: 'changed mind' })).toEqual({
      orderId,
      reason: 'changed mind',
    });
    expect(() => cancelOrderInputSchema.parse({})).toThrow();
    expect(() => cancelOrderInputSchema.parse({ orderId: 'not-a-uuid' })).toThrow();
    expect(() => cancelOrderInputSchema.parse({ orderId, reason: 'x'.repeat(201) })).toThrow();
  });

  it('validates and normalizes evaluation token requests', () => {
    expect(
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: ['peanuts', 'nuts', 'milk'],
        city: 'Delhi',
        budget: 500,
      }),
    ).toEqual({
      diet: 'veg',
      allergens: ['dairy', 'peanut', 'tree_nut'],
      city: 'Delhi',
      budget: 500,
    });
    expect(
      evalTokenRequestSchema.parse({
        diet: 'eggetarian',
        allergens: [],
        city: 'Pune',
      }),
    ).toEqual({ diet: 'eggetarian', allergens: [], city: 'Pune' });

    expect(() =>
      evalTokenRequestSchema.parse({
        diet: 'vegan',
        allergens: [],
        city: 'Delhi',
      }),
    ).toThrow();
    expect(() =>
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: ['mystery'],
        city: 'Delhi',
      }),
    ).toThrow();
    expect(() =>
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: [],
        city: 'Unknown',
      }),
    ).toThrow();
    expect(() =>
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: [],
        city: 'Delhi',
        budget: 0,
      }),
    ).toThrow();
    expect(() =>
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: [],
        city: 'Delhi',
        userId: 'not-allowed',
      }),
    ).toThrow();
    expect(() =>
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: 'peanut',
        city: 'Delhi',
      }),
    ).toThrow();
  });
});
