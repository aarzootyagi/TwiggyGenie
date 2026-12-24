import {
  dietAllowsDish,
  type AllergenDataStatus,
  type CanonicalAllergen,
  type DishVegType,
  type ProfileDiet,
} from './allergens.js';
import { DomainError } from './domain-error.js';

export interface DishSafety {
  id?: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  allergenDataStatus: AllergenDataStatus;
  allergens: readonly CanonicalAllergen[];
}

export interface ProfilePolicy {
  diet: ProfileDiet;
  allergens: readonly CanonicalAllergen[];
}

export function assertRestaurantOpen(restaurant: { id?: string; isOpen: boolean }): void {
  if (!restaurant.isOpen) {
    throw new DomainError('RESTAURANT_CLOSED', 'Restaurant is currently closed.', {
      ...(restaurant.id === undefined ? {} : { restaurantId: restaurant.id }),
    });
  }
}

export function assertCityMatch(profileCity: string, requestedCity?: string): void {
  if (requestedCity !== undefined && requestedCity !== profileCity) {
    throw new DomainError('CITY_MISMATCH', 'Requested city does not match the user profile city.', {
      profileCity,
      requestedCity,
    });
  }
}

export function assertDishAllowedForDiet(diet: ProfileDiet, dish: DishSafety): void {
  if (!dietAllowsDish(diet, dish)) {
    throw new DomainError('DIET_BLOCKED', 'Dish does not satisfy the dietary profile.', {
      ...(dish.id === undefined ? {} : { dishId: dish.id }),
      diet,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
    });
  }
}

export function assertDishAllowedForAllergens(
  allergens: readonly CanonicalAllergen[],
  dish: DishSafety,
): void {
  if (allergens.length === 0) {
    return;
  }

  if (dish.allergenDataStatus === 'UNKNOWN') {
    throw new DomainError(
      'ALLERGEN_DATA_UNKNOWN',
      'Dish allergen metadata is incomplete and cannot be treated as safe.',
      {
        ...(dish.id === undefined ? {} : { dishId: dish.id }),
      },
    );
  }

  const blocked = allergens.filter((allergen) => dish.allergens.includes(allergen));
  if (blocked.length > 0) {
    throw new DomainError('ALLERGEN_BLOCKED', 'Dish contains a declared allergen in the profile.', {
      ...(dish.id === undefined ? {} : { dishId: dish.id }),
      allergens: blocked,
    });
  }
}

export function assertDishAllowedForProfile(profile: ProfilePolicy, dish: DishSafety): void {
  assertDishAllowedForDiet(profile.diet, dish);
  assertDishAllowedForAllergens(profile.allergens, dish);
}

export function isDishAllowedForProfile(profile: ProfilePolicy, dish: DishSafety): boolean {
  if (!dietAllowsDish(profile.diet, dish)) {
    return false;
  }

  if (profile.allergens.length === 0) {
    return true;
  }

  if (dish.allergenDataStatus === 'UNKNOWN') {
    return false;
  }

  return !profile.allergens.some((allergen) => dish.allergens.includes(allergen));
}
