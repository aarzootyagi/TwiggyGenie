import type {
  AllergenDataStatus,
  CanonicalAllergen,
  DishVegType,
  ProfileDiet,
} from './allergens.js';
import { computeEtaMinutes, computeTravelMinutes, type Coordinates } from './eta.js';
import { DomainError } from './domain-error.js';
import { assertRestaurantOpen, isDishAllowedForProfile } from './policies.js';
import { effectiveBudgetCap } from './pricing.js';

export interface CatalogueDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergenDataStatus: AllergenDataStatus;
  allergens: readonly CanonicalAllergen[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

export interface CatalogueRestaurant extends Coordinates {
  id: string;
  name: string;
  cityName: string;
  cuisine: string;
  description?: string;
  rating: number;
  isOpen: boolean;
  priceBand: number;
  dishes: readonly CatalogueDish[];
}

export interface CatalogueProfile {
  cityName: string;
  diet: ProfileDiet;
  allergens: readonly CanonicalAllergen[];
  defaultBudgetPaise: number;
}

export interface MenuFilters {
  query?: string;
  maxDishPriceRupees?: number;
  ignoreBudget?: boolean;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  minRating?: number;
  jainFriendly?: boolean;
  limit?: number;
}

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  city?: string;
  ignoreBudget?: boolean;
  minRating?: number;
  maxDishPriceRupees?: number;
  maxBudgetRupees?: number;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  limit?: number;
}

export interface MenuDishResult {
  id: string;
  restaurantId: string;
  name: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergenDataStatus: AllergenDataStatus;
  allergens: CanonicalAllergen[];
  pricePaise: number;
  prepMinutes: number;
  etaMinutes: number;
  rating: number;
}

export interface MenuResult {
  restaurant: {
    id: string;
    name: string;
    cityName: string;
    cuisine: string;
    rating: number;
    isOpen: boolean;
    priceBand: number;
  };
  dishes: MenuDishResult[];
  eligibleDishCount: number;
}

export interface RestaurantSearchResult {
  restaurant: {
    id: string;
    name: string;
    cityName: string;
    cuisine: string;
    rating: number;
    isOpen: boolean;
    priceBand: number;
    matchingDishCount: number;
    minimumDishPricePaise: number;
    minimumEtaMinutes: number;
  };
}

function assertIntegerInRange(
  value: number | undefined,
  field: string,
  min: number,
  max: number,
): void {
  if (value === undefined) {
    return;
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${field} must be an integer from ${min} to ${max}.`,
      {
        field,
      },
    );
  }
}

function assertNumberInRange(
  value: number | undefined,
  field: string,
  min: number,
  max: number,
): void {
  if (value === undefined) {
    return;
  }
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new DomainError('INVALID_ARGUMENT', `${field} must be between ${min} and ${max}.`, {
      field,
    });
  }
}

function validateCommonFilters(
  filters: {
    query?: string;
    maxDishPriceRupees?: number;
    maxEtaMinutes?: number;
    minSpiceLevel?: number;
    maxSpiceLevel?: number;
    minRating?: number;
    limit?: number;
  },
  limitMax: number,
): void {
  if (filters.query !== undefined && filters.query.length > 100) {
    throw new DomainError('INVALID_ARGUMENT', 'query must be at most 100 characters.');
  }
  if (filters.maxDishPriceRupees !== undefined) {
    assertIntegerInRange(filters.maxDishPriceRupees, 'maxDishPriceRupees', 1, 10_000_000);
  }
  if (filters.maxEtaMinutes !== undefined) {
    assertIntegerInRange(filters.maxEtaMinutes, 'maxEtaMinutes', 1, 180);
  }
  assertIntegerInRange(filters.minSpiceLevel, 'minSpiceLevel', 0, 5);
  assertIntegerInRange(filters.maxSpiceLevel, 'maxSpiceLevel', 0, 5);
  assertNumberInRange(filters.minRating, 'minRating', 0, 5);
  assertIntegerInRange(filters.limit, 'limit', 1, limitMax);
  if (
    filters.minSpiceLevel !== undefined &&
    filters.maxSpiceLevel !== undefined &&
    filters.minSpiceLevel > filters.maxSpiceLevel
  ) {
    throw new DomainError('INVALID_ARGUMENT', 'minSpiceLevel cannot exceed maxSpiceLevel.');
  }
}

interface DishEligibilityOptions {
  profile: CatalogueProfile;
  effectiveBudgetPaise: number;
  travelMinutes: number;
  filters: {
    query?: string;
    maxDishPriceRupees?: number;
    maxEtaMinutes?: number;
    minSpiceLevel?: number;
    maxSpiceLevel?: number;
    minRating?: number;
    jainFriendly?: boolean;
  };
}

function eligibleDish(dish: CatalogueDish, options: DishEligibilityOptions): MenuDishResult | null {
  const { profile, filters } = options;
  if (!isDishAllowedForProfile(profile, dish)) {
    return null;
  }

  if (dish.pricePaise > options.effectiveBudgetPaise) {
    return null;
  }

  if (
    filters.maxDishPriceRupees !== undefined &&
    dish.pricePaise > filters.maxDishPriceRupees * 100
  ) {
    return null;
  }

  if (filters.minSpiceLevel !== undefined && dish.spiceLevel < filters.minSpiceLevel) {
    return null;
  }

  if (filters.maxSpiceLevel !== undefined && dish.spiceLevel > filters.maxSpiceLevel) {
    return null;
  }

  if (filters.minRating !== undefined && dish.rating < filters.minRating) {
    return null;
  }

  if (filters.jainFriendly !== undefined && dish.jainFriendly !== filters.jainFriendly) {
    return null;
  }

  if (filters.query !== undefined && filters.query.trim() !== '') {
    if (!dish.name.toLowerCase().includes(filters.query.trim().toLowerCase())) {
      return null;
    }
  }

  const etaMinutes = dish.prepMinutes + options.travelMinutes;
  if (filters.maxEtaMinutes !== undefined && etaMinutes > filters.maxEtaMinutes) {
    return null;
  }

  return {
    id: dish.id,
    restaurantId: dish.restaurantId,
    name: dish.name,
    vegType: dish.vegType,
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
    allergenDataStatus: dish.allergenDataStatus,
    allergens: [...dish.allergens],
    pricePaise: dish.pricePaise,
    prepMinutes: dish.prepMinutes,
    etaMinutes,
    rating: dish.rating,
  };
}

export function filterMenuForProfile(params: {
  restaurant: CatalogueRestaurant;
  profile: CatalogueProfile;
  destination: Coordinates;
  filters?: MenuFilters;
}): MenuResult {
  const { restaurant, profile, destination } = params;
  const filters = params.filters ?? {};

  validateCommonFilters(filters, 50);
  assertRestaurantOpen(restaurant);

  const travelMinutes = computeTravelMinutes(restaurant, destination);
  const effectiveBudgetPaise =
    filters.ignoreBudget === true
      ? Number.MAX_SAFE_INTEGER
      : filters.maxDishPriceRupees === undefined
        ? effectiveBudgetCap(profile.defaultBudgetPaise)
        : filters.maxDishPriceRupees * 100;

  const eligible: MenuDishResult[] = [];
  for (const dish of restaurant.dishes) {
    const result = eligibleDish(dish, {
      profile,
      effectiveBudgetPaise,
      travelMinutes,
      filters,
    });
    if (result !== null) {
      eligible.push(result);
    }
  }

  const limit = filters.limit ?? 50;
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
    dishes: eligible.slice(0, limit),
    eligibleDishCount: eligible.length,
  };
}

export function searchRestaurantsForProfile(params: {
  profile: CatalogueProfile;
  restaurants: readonly CatalogueRestaurant[];
  destination: Coordinates;
  filters?: SearchFilters;
}): RestaurantSearchResult[] {
  const { profile, restaurants, destination } = params;
  const filters = params.filters ?? {};

  validateCommonFilters(filters, 20);
  const searchCity = filters.city ?? profile.cityName;

  if (filters.maxBudgetRupees !== undefined) {
    assertIntegerInRange(filters.maxBudgetRupees, 'maxBudgetRupees', 1, 10_000_000);
  }

  const requestedBudgetCap =
    filters.maxBudgetRupees === undefined ? null : filters.maxBudgetRupees * 100;
  const effectiveBudgetPaise =
    filters.ignoreBudget === true
      ? Number.MAX_SAFE_INTEGER
      : requestedBudgetCap === null
        ? effectiveBudgetCap(profile.defaultBudgetPaise)
        : requestedBudgetCap;
  const normalizedCuisine = filters.cuisine?.trim().toLowerCase();
  const normalizedQuery = normalizeRestaurantSearchQuery(filters.query);

  const matches: RestaurantSearchResult[] = [];
  for (const restaurant of restaurants) {
    if (restaurant.cityName !== searchCity || !restaurant.isOpen) {
      continue;
    }
    if (filters.minRating !== undefined && restaurant.rating < filters.minRating) {
      continue;
    }
    if (
      normalizedCuisine !== undefined &&
      normalizedCuisine !== '' &&
      restaurant.cuisine.toLowerCase() !== normalizedCuisine
    ) {
      continue;
    }
    if (normalizedQuery !== undefined) {
      const needle = normalizedQuery;
      if (
        !restaurant.name.toLowerCase().includes(needle) &&
        !restaurant.cuisine.toLowerCase().includes(needle)
      ) {
        continue;
      }
    }

    const travelMinutes = computeTravelMinutes(restaurant, destination);
    const dishes: MenuDishResult[] = [];
    const dishFilters = {
      ...(filters.maxDishPriceRupees === undefined
        ? {}
        : { maxDishPriceRupees: filters.maxDishPriceRupees }),
      ...(filters.maxEtaMinutes === undefined ? {} : { maxEtaMinutes: filters.maxEtaMinutes }),
      ...(filters.minSpiceLevel === undefined ? {} : { minSpiceLevel: filters.minSpiceLevel }),
      ...(filters.maxSpiceLevel === undefined ? {} : { maxSpiceLevel: filters.maxSpiceLevel }),
    };
    for (const dish of restaurant.dishes) {
      const result = eligibleDish(dish, {
        profile,
        effectiveBudgetPaise,
        travelMinutes,
        filters: dishFilters,
      });
      if (result !== null) {
        dishes.push(result);
      }
    }

    if (dishes.length === 0) {
      continue;
    }

    matches.push({
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        cityName: restaurant.cityName,
        cuisine: restaurant.cuisine,
        rating: restaurant.rating,
        isOpen: restaurant.isOpen,
        priceBand: restaurant.priceBand,
        matchingDishCount: dishes.length,
        minimumDishPricePaise: Math.min(...dishes.map((dish) => dish.pricePaise)),
        minimumEtaMinutes: Math.min(...dishes.map((dish) => dish.etaMinutes)),
      },
    });
  }

  matches.sort((a, b) => {
    if (b.restaurant.rating !== a.restaurant.rating) {
      return b.restaurant.rating - a.restaurant.rating;
    }
    return a.restaurant.id.localeCompare(b.restaurant.id);
  });

  const limit = filters.limit ?? 20;
  return matches.slice(0, limit);
}

function normalizeRestaurantSearchQuery(query: string | undefined): string | undefined {
  if (query === undefined) return undefined;
  const normalized = query.trim().toLowerCase();
  if (
    /^(?:(?:all|only|strictly)\s+)?(?:veg|vegetarian|vegetarian-friendly)(?:\s+(?:restaurants?|places?))?$/.test(
      normalized,
    )
  ) {
    return undefined;
  }
  return normalized || undefined;
}

export function computeDishEtaForProfile(
  restaurant: Coordinates,
  destination: Coordinates,
  dishPrepMinutes: readonly number[] | number,
): number {
  return computeEtaMinutes(restaurant, destination, dishPrepMinutes).etaMinutes;
}
