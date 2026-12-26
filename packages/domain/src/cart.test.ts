import { describe, expect, it } from 'vitest';
import {
  DomainError,
  applyAddToCart,
  evaluateCart,
  type CartDish,
  type CartProfile,
  type CartRestaurant,
  type CartState,
} from './index.js';

function expectDomainError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DomainError);
  expect((caught as DomainError).code).toBe(code);
}

const restaurantA: CartRestaurant = {
  id: 'R001',
  cityName: 'Bengaluru',
  isOpen: true,
  lat: 12.97,
  lng: 77.59,
};
const restaurantB: CartRestaurant = {
  id: 'R002',
  cityName: 'Mumbai',
  isOpen: true,
  lat: 12.98,
  lng: 77.6,
};
const destination = { lat: 12.97, lng: 77.59 };

const dishes: readonly CartDish[] = [
  {
    id: 'D0001',
    restaurantId: 'R001',
    name: 'Paneer Tikka',
    vegType: 'VEG',
    jainFriendly: true,
    allergenDataStatus: 'KNOWN',
    allergens: ['dairy'],
    pricePaise: 25000,
    prepMinutes: 10,
  },
  {
    id: 'D0002',
    restaurantId: 'R001',
    name: 'Egg Curry',
    vegType: 'EGG',
    jainFriendly: false,
    allergenDataStatus: 'KNOWN',
    allergens: ['egg'],
    pricePaise: 18000,
    prepMinutes: 20,
  },
  {
    id: 'D0003',
    restaurantId: 'R001',
    name: 'Peanut Chaat',
    vegType: 'VEG',
    jainFriendly: false,
    allergenDataStatus: 'KNOWN',
    allergens: ['peanut', 'gluten'],
    pricePaise: 9000,
    prepMinutes: 12,
  },
  {
    id: 'D0004',
    restaurantId: 'R001',
    name: 'Mystery Curry',
    vegType: 'VEG',
    jainFriendly: true,
    allergenDataStatus: 'UNKNOWN',
    allergens: [],
    pricePaise: 12000,
    prepMinutes: 15,
  },
  {
    id: 'D0005',
    restaurantId: 'R001',
    name: 'Chicken Biryani',
    vegType: 'NONVEG',
    jainFriendly: false,
    allergenDataStatus: 'KNOWN',
    allergens: [],
    pricePaise: 30000,
    prepMinutes: 30,
  },
  {
    id: 'D0006',
    restaurantId: 'R002',
    name: 'Other Restaurant Dal',
    vegType: 'VEG',
    jainFriendly: true,
    allergenDataStatus: 'KNOWN',
    allergens: [],
    pricePaise: 10000,
    prepMinutes: 10,
  },
];
const dishesById = new Map(dishes.map((dish) => [dish.id, dish]));

const baseProfile: CartProfile = {
  deliveryCityName: 'Bengaluru',
  diet: 'VEG',
  allergens: [],
  defaultBudgetPaise: 200000,
};

function emptyCart(overrides: Partial<CartState> = {}): CartState {
  return {
    restaurantId: null,
    version: 0,
    items: [],
    budgetLimitPaise: null,
    maxEtaMinutes: null,
    ...overrides,
  };
}

function add(
  cart: CartState,
  dishId: string,
  quantity: number,
  overrides: Partial<{
    notes: string | null;
    replaceDishId: string;
    maxBudgetRupees: number;
    maxEtaMinutes: number;
    profile: CartProfile;
    restaurant: CartRestaurant;
    feePaise: number;
    taxPaise: number;
  }> = {},
) {
  return applyAddToCart({
    cart,
    input: {
      dishId,
      quantity,
      ...(overrides.notes === undefined ? {} : { notes: overrides.notes }),
      ...(overrides.replaceDishId === undefined ? {} : { replaceDishId: overrides.replaceDishId }),
      ...(overrides.maxBudgetRupees === undefined
        ? {}
        : { maxBudgetRupees: overrides.maxBudgetRupees }),
      ...(overrides.maxEtaMinutes === undefined ? {} : { maxEtaMinutes: overrides.maxEtaMinutes }),
    },
    profile: overrides.profile ?? baseProfile,
    restaurant: overrides.restaurant ?? restaurantA,
    dishesById,
    destination,
    ...(overrides.feePaise === undefined ? {} : { feePaise: overrides.feePaise }),
    ...(overrides.taxPaise === undefined ? {} : { taxPaise: overrides.taxPaise }),
  });
}

describe('cart mutations', () => {
  it('blocks cross-city adds and order evaluation but allows clearing the old cart', () => {
    expectDomainError(
      () => add(emptyCart(), 'D0006', 1, { restaurant: restaurantB }),
      'CITY_MISMATCH',
    );

    const crossCityCart = emptyCart({
      restaurantId: restaurantB.id,
      items: [{ dishId: 'D0006', quantity: 1, notes: null }],
    });
    expectDomainError(
      () =>
        evaluateCart({
          cart: crossCityCart,
          profile: baseProfile,
          restaurant: restaurantB,
          dishesById,
          destination,
        }),
      'CITY_MISMATCH',
    );
    expect(add(crossCityCart, 'D0006', 0, { restaurant: restaurantB }).state.items).toEqual([]);
  });
  it('adds lines, treats quantity as absolute, updates notes, and bumps version', () => {
    const first = add(emptyCart(), 'D0001', 1, { notes: 'less oil' });
    expect(first.state).toEqual({
      restaurantId: 'R001',
      version: 1,
      items: [{ dishId: 'D0001', quantity: 1, notes: 'less oil' }],
      budgetLimitPaise: null,
      maxEtaMinutes: null,
    });
    expect(first.pricing).toEqual({
      lineTotalsPaise: [25000],
      subtotalPaise: 25000,
      feePaise: 0,
      taxPaise: 0,
      totalPaise: 25000,
    });
    expect(first.etaMinutes).toBe(11);
    expect(first.invalidatedPreview).toBe(true);

    const second = add(first.state, 'D0001', 3, { notes: 'extra spicy' });
    expect(second.state.version).toBe(2);
    expect(second.state.items).toEqual([{ dishId: 'D0001', quantity: 3, notes: 'extra spicy' }]);
    expect(second.pricing.subtotalPaise).toBe(75000);

    const third = add(second.state, 'D0001', 2);
    expect(third.state.items).toEqual([{ dishId: 'D0001', quantity: 2, notes: 'extra spicy' }]);
  });

  it('adds multiple dishes from the same restaurant and uses the max prep time', () => {
    const first = add(emptyCart(), 'D0001', 1);
    const result = add(first.state, 'D0002', 2, {
      profile: { ...baseProfile, diet: 'NONVEG' },
    });
    expect(result.state.items).toHaveLength(2);
    expect(result.state.version).toBe(2);
    expect(result.pricing.subtotalPaise).toBe(25000 + 36000);
    // D0002 prep is the maximum (20) plus travel 1 with identical coordinates.
    expect(result.etaMinutes).toBe(21);
  });

  it('removes a line with quantity zero and allows removing the final line', () => {
    const first = add(emptyCart(), 'D0001', 2);
    const withSecond = add(first.state, 'D0002', 1, {
      profile: { ...baseProfile, diet: 'NONVEG' },
    });
    const removed = add(withSecond.state, 'D0001', 0);
    expect(removed.state.items).toEqual([{ dishId: 'D0002', quantity: 1, notes: null }]);
    expect(removed.state.version).toBe(3);

    const cleared = add(removed.state, 'D0002', 0);
    expect(cleared.state.items).toEqual([]);
    expect(cleared.state.version).toBe(4);
    expect(cleared.pricing.totalPaise).toBe(0);
    expect(cleared.etaMinutes).toBeNull();

    expectDomainError(() => add(cleared.state, 'D0002', 0), 'INVALID_ARGUMENT');
    expectDomainError(() => add(emptyCart(), 'D0002', 0), 'INVALID_ARGUMENT');
  });

  it('replaces a line atomically while preserving notes unless overridden', () => {
    const first = add(emptyCart(), 'D0001', 2, { notes: 'original' });
    const replaced = add(first.state, 'D0003', 1, { replaceDishId: 'D0001' });
    expect(replaced.state.items).toEqual([{ dishId: 'D0003', quantity: 1, notes: 'original' }]);
    expect(replaced.pricing.subtotalPaise).toBe(9000);

    const replacedWithNotes = add(first.state, 'D0003', 4, {
      replaceDishId: 'D0001',
      notes: 'new note',
    });
    expect(replacedWithNotes.state.items).toEqual([
      { dishId: 'D0003', quantity: 4, notes: 'new note' },
    ]);

    expectDomainError(
      () => add(first.state, 'D0003', 1, { replaceDishId: 'D0003' }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () => add(first.state, 'D0003', 1, { replaceDishId: 'D0002' }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () => add(first.state, 'D0002', 1, { replaceDishId: 'D0001' }),
      'DIET_BLOCKED',
    );
    expectDomainError(
      () => add(first.state, 'D0003', 1, { replaceDishId: 'D0004' }),
      'INVALID_ARGUMENT',
    );
  });

  it('blocks adding from a different city even after the cart is emptied', () => {
    const first = add(emptyCart(), 'D0001', 1);
    expectDomainError(
      () =>
        applyAddToCart({
          cart: first.state,
          input: { dishId: 'D0006', quantity: 1 },
          profile: baseProfile,
          restaurant: restaurantB,
          dishesById,
          destination,
        }),
      'CART_RESTAURANT_CONFLICT',
    );

    const cleared = add(first.state, 'D0001', 0);
    expectDomainError(
      () =>
        applyAddToCart({
          cart: cleared.state,
          input: { dishId: 'D0006', quantity: 1 },
          profile: baseProfile,
          restaurant: restaurantB,
          dishesById,
          destination,
        }),
      'CITY_MISMATCH',
    );
  });

  it('tightens budget and ETA caps on requests and never relaxes existing limits', () => {
    const first = add(emptyCart(), 'D0001', 1, {
      maxBudgetRupees: 400,
      maxEtaMinutes: 30,
    });
    expect(first.state.budgetLimitPaise).toBe(40000);
    expect(first.state.maxEtaMinutes).toBe(30);

    const relaxedAttempt = add(first.state, 'D0001', 1, {
      maxBudgetRupees: 900,
      maxEtaMinutes: 120,
    });
    expect(relaxedAttempt.state.budgetLimitPaise).toBe(40000);
    expect(relaxedAttempt.state.maxEtaMinutes).toBe(30);

    const stricter = add(relaxedAttempt.state, 'D0001', 1, {
      maxBudgetRupees: 300,
      maxEtaMinutes: 20,
    });
    expect(stricter.state.budgetLimitPaise).toBe(30000);
    expect(stricter.state.maxEtaMinutes).toBe(20);
  });

  it('enforces profile budget, cart budget cap, modeled fees, and ETA limits', () => {
    expectDomainError(
      () =>
        add(emptyCart(), 'D0005', 1, {
          profile: { ...baseProfile, diet: 'NONVEG' },
          maxBudgetRupees: 299,
        }),
      'BUDGET_EXCEEDED',
    );
    expectDomainError(
      () =>
        add(emptyCart(), 'D0001', 1, {
          maxBudgetRupees: 200,
        }),
      'BUDGET_EXCEEDED',
    );
    expectDomainError(
      () =>
        add(emptyCart(), 'D0001', 1, {
          profile: { ...baseProfile, defaultBudgetPaise: 24999 },
        }),
      'BUDGET_EXCEEDED',
    );
    expectDomainError(
      () =>
        add(emptyCart(), 'D0001', 1, {
          feePaise: 1,
          profile: { ...baseProfile, defaultBudgetPaise: 25000 },
        }),
      'BUDGET_EXCEEDED',
    );
    expectDomainError(() => add(emptyCart(), 'D0001', 1, { maxEtaMinutes: 10 }), 'ETA_EXCEEDED');
    const withFee = add(emptyCart(), 'D0001', 1, {
      feePaise: 1000,
      taxPaise: 500,
      profile: { ...baseProfile, defaultBudgetPaise: 26500 },
    });
    expect(withFee.pricing.totalPaise).toBe(26500);
    expect(withFee.pricing.feePaise).toBe(1000);
    expect(withFee.pricing.taxPaise).toBe(500);
  });

  it('rechecks restaurant open status, dish ID, dishes, diet, allergens, and unknown metadata', () => {
    expectDomainError(
      () =>
        add(emptyCart(), 'D0001', 1, {
          restaurant: { ...restaurantA, isOpen: false },
        }),
      'RESTAURANT_CLOSED',
    );
    expectDomainError(() => add(emptyCart(), 'd1', 1), 'INVALID_ARGUMENT');
    expectDomainError(() => add(emptyCart(), 'D9999', 1), 'NOT_FOUND');
    expectDomainError(
      () => add(emptyCart(), 'D0006', 1, { restaurant: restaurantA }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () =>
        add(emptyCart(), 'D0002', 1, {
          profile: { ...baseProfile, diet: 'VEG' },
        }),
      'DIET_BLOCKED',
    );
    expect(() =>
      add(emptyCart(), 'D0001', 1, {
        profile: { ...baseProfile, diet: 'JAIN' },
      }),
    ).not.toThrow();
    expectDomainError(
      () =>
        add(emptyCart(), 'D0003', 1, {
          profile: { ...baseProfile, diet: 'JAIN' },
        }),
      'DIET_BLOCKED',
    );
    expectDomainError(
      () =>
        add(emptyCart(), 'D0002', 1, {
          profile: { ...baseProfile, diet: 'JAIN' },
        }),
      'DIET_BLOCKED',
    );
    expectDomainError(
      () =>
        add(emptyCart(), 'D0001', 1, {
          profile: { ...baseProfile, allergens: ['dairy'] },
        }),
      'ALLERGEN_BLOCKED',
    );
    expectDomainError(
      () =>
        add(emptyCart(), 'D0004', 1, {
          profile: { ...baseProfile, allergens: ['peanut'] },
        }),
      'ALLERGEN_DATA_UNKNOWN',
    );
    expect(() =>
      add(emptyCart(), 'D0004', 1, {
        profile: { ...baseProfile, allergens: [] },
      }),
    ).not.toThrow();
    expect(() =>
      add(emptyCart(), 'D0002', 1, {
        profile: { ...baseProfile, diet: 'EGGETARIAN', allergens: [] },
      }),
    ).not.toThrow();
  });

  it('rejects malformed inputs and invalid cart versions', () => {
    expectDomainError(() => add(emptyCart(), 'D0001', -1), 'INVALID_ARGUMENT');
    expectDomainError(() => add(emptyCart(), 'D0001', 21), 'INVALID_ARGUMENT');
    expectDomainError(() => add(emptyCart(), 'D0001', 1.5), 'INVALID_ARGUMENT');
    expectDomainError(
      () => add(emptyCart(), 'D0001', 1, { notes: 'x'.repeat(201) }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () => add(emptyCart(), 'D0001', 1, { maxBudgetRupees: 0 }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () => add(emptyCart(), 'D0001', 1, { maxEtaMinutes: 181 }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(() => add(emptyCart({ version: -1 }), 'D0001', 1), 'INVALID_ARGUMENT');
    expectDomainError(() => add(emptyCart(), 'D0001', 0), 'INVALID_ARGUMENT');
  });
});

describe('cart evaluation for preview and placement', () => {
  it('evaluates a non-empty cart with the same policy and pricing rules', () => {
    const cart = emptyCart({
      restaurantId: 'R001',
      version: 2,
      items: [
        { dishId: 'D0001', quantity: 2, notes: null },
        { dishId: 'D0003', quantity: 1, notes: 'crisp' },
      ],
    });
    const result = evaluateCart({
      cart,
      profile: baseProfile,
      restaurant: restaurantA,
      dishesById,
      destination,
    });
    expect(result.lines).toHaveLength(2);
    expect(result.lines[0]?.lineTotalPaise).toBe(50000);
    expect(result.lines[1]?.dish.id).toBe('D0003');
    expect(result.pricing.totalPaise).toBe(59000);
    expect(result.prepMinutes).toBe(12);
    expect(result.travelMinutes).toBe(1);
    expect(result.etaMinutes).toBe(13);
  });

  it('rejects empty, stale, cross-restaurant, policy, note, budget, and ETA failures', () => {
    const valid = emptyCart({
      restaurantId: 'R001',
      version: 1,
      items: [{ dishId: 'D0001', quantity: 1, notes: null }],
    });
    expectDomainError(
      () =>
        evaluateCart({
          cart: emptyCart(),
          profile: baseProfile,
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'CART_EMPTY',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: valid,
          profile: baseProfile,
          restaurant: { ...restaurantA, isOpen: false },
          dishesById,
          destination,
        }),
      'RESTAURANT_CLOSED',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: { ...valid, restaurantId: 'R002' },
          profile: baseProfile,
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'CART_RESTAURANT_CONFLICT',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: { ...valid, items: [{ dishId: 'D9999', quantity: 1, notes: null }] },
          profile: baseProfile,
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'NOT_FOUND',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: { ...valid, items: [{ dishId: 'D0006', quantity: 1, notes: null }] },
          profile: baseProfile,
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'CART_RESTAURANT_CONFLICT',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: {
            ...valid,
            items: [{ dishId: 'D0001', quantity: 1, notes: 'x'.repeat(201) }],
          },
          profile: baseProfile,
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: valid,
          profile: { ...baseProfile, allergens: ['dairy'] },
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'ALLERGEN_BLOCKED',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: valid,
          profile: { ...baseProfile, defaultBudgetPaise: 1000 },
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'BUDGET_EXCEEDED',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: valid,
          profile: { ...baseProfile, defaultBudgetPaise: 25000 },
          restaurant: restaurantA,
          dishesById,
          destination,
          feePaise: 1000,
        }),
      'BUDGET_EXCEEDED',
    );
    expectDomainError(
      () =>
        evaluateCart({
          cart: { ...valid, maxEtaMinutes: 10 },
          profile: baseProfile,
          restaurant: restaurantA,
          dishesById,
          destination,
        }),
      'ETA_EXCEEDED',
    );
  });
});
