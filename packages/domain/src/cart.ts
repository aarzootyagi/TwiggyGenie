import type {
  AllergenDataStatus,
  CanonicalAllergen,
  DishVegType,
  ProfileDiet,
} from './allergens.js';
import { computeEtaMinutes, assertWithinEta, type Coordinates } from './eta.js';
import { DomainError } from './domain-error.js';
import { assertDishAllowedForProfile, assertRestaurantOpen } from './policies.js';
import { assertWithinBudget, calculatePricing, type PricingBreakdown } from './pricing.js';

export interface CartLine {
  dishId: string;
  quantity: number;
  notes: string | null;
}

export interface CartState {
  restaurantId: string | null;
  version: number;
  items: readonly CartLine[];
  budgetLimitPaise: number | null;
  maxEtaMinutes: number | null;
}

export interface CartDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  allergenDataStatus: AllergenDataStatus;
  allergens: readonly CanonicalAllergen[];
  pricePaise: number;
  prepMinutes: number;
}

export interface CartRestaurant extends Coordinates {
  id: string;
  cityName: string;
  isOpen: boolean;
}

export interface CartProfile {
  deliveryCityName: string;
  diet: ProfileDiet;
  allergens: readonly CanonicalAllergen[];
  defaultBudgetPaise: number;
}

export interface AddToCartInput {
  dishId: string;
  quantity: number;
  notes?: string | null;
  replaceDishId?: string;
  maxBudgetRupees?: number;
  maxEtaMinutes?: number;
}

export interface CartMutationParams {
  cart: CartState;
  input: AddToCartInput;
  profile: CartProfile;
  restaurant: CartRestaurant;
  dishesById: ReadonlyMap<string, CartDish>;
  destination: Coordinates;
  feePaise?: number;
  taxPaise?: number;
}

export interface CartMutationResult {
  state: CartState;
  pricing: PricingBreakdown;
  etaMinutes: number | null;
  invalidatedPreview: true;
}

function assertDishId(id: string, field: string): void {
  if (!/^D\d{4}$/.test(id)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} must match D####.`, { field });
  }
}

function validateInput(input: AddToCartInput): void {
  assertDishId(input.dishId, 'dishId');
  if (input.replaceDishId !== undefined) {
    assertDishId(input.replaceDishId, 'replaceDishId');
  }

  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 20) {
    throw new DomainError('INVALID_ARGUMENT', 'Quantity must be an integer between 0 and 20.', {
      field: 'quantity',
    });
  }

  if (input.replaceDishId !== undefined && input.quantity === 0) {
    throw new DomainError('INVALID_ARGUMENT', 'Replacement requires a positive quantity.');
  }

  if (input.notes !== undefined && input.notes !== null) {
    if (typeof input.notes !== 'string' || input.notes.length > 200) {
      throw new DomainError('INVALID_ARGUMENT', 'Notes must be at most 200 characters.', {
        field: 'notes',
      });
    }
  }

  if (input.maxBudgetRupees !== undefined) {
    if (
      !Number.isInteger(input.maxBudgetRupees) ||
      input.maxBudgetRupees < 1 ||
      input.maxBudgetRupees > 10_000_000
    ) {
      throw new DomainError('INVALID_ARGUMENT', 'maxBudgetRupees must be a positive integer.');
    }
  }

  if (input.maxEtaMinutes !== undefined) {
    if (
      !Number.isInteger(input.maxEtaMinutes) ||
      input.maxEtaMinutes < 1 ||
      input.maxEtaMinutes > 180
    ) {
      throw new DomainError('INVALID_ARGUMENT', 'maxEtaMinutes must be an integer from 1 to 180.');
    }
  }
}

function minNullable(
  first: number | null | undefined,
  second: number | null | undefined,
): number | null {
  if (first === undefined || first === null) {
    return second ?? null;
  }
  if (second === undefined || second === null) {
    return first;
  }
  return Math.min(first, second);
}

export function applyAddToCart(params: CartMutationParams): CartMutationResult {
  const { cart, input, profile, restaurant, dishesById, destination } = params;
  validateInput(input);

  if (!Number.isInteger(cart.version) || cart.version < 0) {
    throw new DomainError('INVALID_ARGUMENT', 'Cart version must be a non-negative integer.');
  }

  assertRestaurantOpen(restaurant);

  const existingLine = cart.items.find((line) => line.dishId === input.dishId);

  if (input.quantity === 0) {
    if (cart.items.length === 0 || existingLine === undefined) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        'Quantity zero is only valid for an existing line.',
      );
    }

    const items = cart.items.filter((line) => line.dishId !== input.dishId);
    return finalizeMutation({
      cart,
      items,
      restaurantId: cart.restaurantId ?? restaurant.id,
      profile,
      restaurant,
      dishesById,
      destination,
      budgetLimitPaise: cart.budgetLimitPaise,
      maxEtaMinutes: cart.maxEtaMinutes,
      feePaise: params.feePaise,
      taxPaise: params.taxPaise,
    });
  }

  const selectedDish = dishesById.get(input.dishId);
  if (selectedDish === undefined) {
    throw new DomainError('NOT_FOUND', 'Dish was not found.', { dishId: input.dishId });
  }

  if (selectedDish.restaurantId !== restaurant.id) {
    throw new DomainError('INVALID_ARGUMENT', 'Dish does not belong to the selected restaurant.');
  }
  if (
    cart.items.length > 0 &&
    cart.restaurantId !== null &&
    cart.restaurantId !== selectedDish.restaurantId
  ) {
    throw new DomainError(
      'CART_RESTAURANT_CONFLICT',
      'Cart can only contain dishes from one restaurant.',
      { cartRestaurantId: cart.restaurantId, dishRestaurantId: selectedDish.restaurantId },
    );
  }

  assertDeliveryCity(profile.deliveryCityName, restaurant.cityName);

  assertDishAllowedForProfile(profile, {
    id: selectedDish.id,
    vegType: selectedDish.vegType,
    jainFriendly: selectedDish.jainFriendly,
    allergenDataStatus: selectedDish.allergenDataStatus,
    allergens: selectedDish.allergens,
  });

  let items: CartLine[];
  if (input.replaceDishId !== undefined) {
    if (input.replaceDishId === input.dishId) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        'Replacement dish must differ from the removed dish.',
      );
    }

    const replacedLine = cart.items.find((line) => line.dishId === input.replaceDishId);
    if (replacedLine === undefined) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        'replaceDishId does not reference an existing cart line.',
      );
    }

    if (existingLine !== undefined) {
      throw new DomainError('INVALID_ARGUMENT', 'Replacement dish is already in the cart.');
    }

    items = cart.items.map((line) =>
      line.dishId === input.replaceDishId
        ? {
            dishId: selectedDish.id,
            quantity: input.quantity,
            notes: input.notes === undefined ? line.notes : input.notes,
          }
        : line,
    );
  } else if (existingLine !== undefined) {
    items = cart.items.map((line) =>
      line.dishId === selectedDish.id
        ? {
            dishId: selectedDish.id,
            quantity: input.quantity,
            notes: input.notes === undefined ? line.notes : input.notes,
          }
        : line,
    );
  } else {
    items = [
      ...cart.items,
      {
        dishId: selectedDish.id,
        quantity: input.quantity,
        notes: input.notes ?? null,
      },
    ];
  }

  const requestedBudgetCap =
    input.maxBudgetRupees === undefined ? null : input.maxBudgetRupees * 100;
  const requestedEtaCap = input.maxEtaMinutes ?? null;

  return finalizeMutation({
    cart,
    items,
    restaurantId: selectedDish.restaurantId,
    profile,
    restaurant,
    dishesById,
    destination,
    budgetLimitPaise: minNullable(cart.budgetLimitPaise, requestedBudgetCap),
    maxEtaMinutes: minNullable(cart.maxEtaMinutes, requestedEtaCap),
    feePaise: params.feePaise,
    taxPaise: params.taxPaise,
  });
}

interface FinalizeMutationParams {
  cart: CartState;
  items: readonly CartLine[];
  restaurantId: string;
  profile: CartProfile;
  restaurant: CartRestaurant;
  dishesById: ReadonlyMap<string, CartDish>;
  destination: Coordinates;
  budgetLimitPaise: number | null;
  maxEtaMinutes: number | null;
  feePaise?: number;
  taxPaise?: number;
}

function finalizeMutation(params: FinalizeMutationParams): CartMutationResult {
  const dishes: CartDish[] = [];
  for (const line of params.items) {
    const dish = params.dishesById.get(line.dishId);
    if (dish === undefined) {
      throw new DomainError('NOT_FOUND', 'Cart references a dish that was not found.', {
        dishId: line.dishId,
      });
    }
    if (dish.restaurantId !== params.restaurantId) {
      throw new DomainError(
        'CART_RESTAURANT_CONFLICT',
        'Cart contains dishes from multiple restaurants.',
      );
    }
    dishes.push(dish);
  }

  const pricing = calculatePricing(
    params.items.map((line, index) => ({
      unitPricePaise: dishes[index]?.pricePaise ?? 0,
      quantity: line.quantity,
    })),
    { feePaise: params.feePaise, taxPaise: params.taxPaise },
  );

  assertWithinBudget(
    pricing.totalPaise,
    params.profile.defaultBudgetPaise,
    params.budgetLimitPaise,
  );

  let etaMinutes: number | null = null;
  if (params.items.length > 0) {
    const eta = computeEtaMinutes(
      params.restaurant,
      params.destination,
      dishes.map((dish) => dish.prepMinutes),
    );
    assertWithinEta(eta.etaMinutes, params.maxEtaMinutes);
    etaMinutes = eta.etaMinutes;
  }

  return {
    state: {
      restaurantId: params.restaurantId,
      version: params.cart.version + 1,
      items: params.items.map((line) => ({ ...line })),
      budgetLimitPaise: params.budgetLimitPaise,
      maxEtaMinutes: params.maxEtaMinutes,
    },
    pricing,
    etaMinutes,
    invalidatedPreview: true,
  };
}

export interface EvaluatedCartLine {
  dish: CartDish;
  quantity: number;
  notes: string | null;
  unitPricePaise: number;
  lineTotalPaise: number;
}

export interface CartEvaluation {
  lines: EvaluatedCartLine[];
  pricing: PricingBreakdown;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
}

export interface EvaluateCartParams {
  cart: CartState;
  profile: CartProfile;
  restaurant: CartRestaurant;
  dishesById: ReadonlyMap<string, CartDish>;
  destination: Coordinates;
  feePaise?: number;
  taxPaise?: number;
}

/**
 * Validates a non-empty cart against current catalogue, profile, budget, and ETA
 * constraints. Used by preview and placement so both apply the same rules.
 */
export function evaluateCart(params: EvaluateCartParams): CartEvaluation {
  const { cart, profile, restaurant, dishesById, destination } = params;

  if (cart.items.length === 0) {
    throw new DomainError('CART_EMPTY', 'Cannot evaluate an empty cart.');
  }

  assertDeliveryCity(profile.deliveryCityName, restaurant.cityName);
  assertRestaurantOpen(restaurant);

  if (cart.restaurantId !== null && cart.restaurantId !== restaurant.id) {
    throw new DomainError(
      'CART_RESTAURANT_CONFLICT',
      'Cart can only contain dishes from one restaurant.',
      { cartRestaurantId: cart.restaurantId, restaurantId: restaurant.id },
    );
  }

  const lines: EvaluatedCartLine[] = [];
  for (const line of cart.items) {
    const dish = dishesById.get(line.dishId);
    if (dish === undefined) {
      throw new DomainError('NOT_FOUND', 'Cart references a dish that was not found.', {
        dishId: line.dishId,
      });
    }
    if (dish.restaurantId !== restaurant.id) {
      throw new DomainError(
        'CART_RESTAURANT_CONFLICT',
        'Cart contains dishes from multiple restaurants.',
      );
    }
    if (line.notes !== null && line.notes.length > 200) {
      throw new DomainError('INVALID_ARGUMENT', 'Notes must be at most 200 characters.', {
        field: 'notes',
      });
    }

    assertDishAllowedForProfile(profile, {
      id: dish.id,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergenDataStatus: dish.allergenDataStatus,
      allergens: dish.allergens,
    });

    lines.push({
      dish,
      quantity: line.quantity,
      notes: line.notes,
      unitPricePaise: dish.pricePaise,
      lineTotalPaise: dish.pricePaise * line.quantity,
    });
  }

  const pricing = calculatePricing(
    lines.map((line) => ({ unitPricePaise: line.unitPricePaise, quantity: line.quantity })),
    { feePaise: params.feePaise, taxPaise: params.taxPaise },
  );
  assertWithinBudget(pricing.totalPaise, profile.defaultBudgetPaise, cart.budgetLimitPaise);

  const eta = computeEtaMinutes(
    restaurant,
    destination,
    lines.map((line) => line.dish.prepMinutes),
  );
  assertWithinEta(eta.etaMinutes, cart.maxEtaMinutes);

  return {
    lines,
    pricing,
    prepMinutes: eta.prepMinutes,
    travelMinutes: eta.travelMinutes,
    etaMinutes: eta.etaMinutes,
  };
}

function assertDeliveryCity(deliveryCityName: string, restaurantCityName: string): void {
  if (deliveryCityName !== restaurantCityName) {
    throw new DomainError(
      'CITY_MISMATCH',
      'This restaurant is outside the saved delivery city. Change the delivery address before ordering.',
      { deliveryCityName, restaurantCityName },
    );
  }
}
