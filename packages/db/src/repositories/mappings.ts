import {
  CANONICAL_ALLERGENS,
  type AllergenDataStatus,
  type CanonicalAllergen,
  type CatalogueDish,
  type CatalogueRestaurant,
  type CitySummary,
  type DishVegType,
  type ProfileDiet,
} from '@twiggy/domain';
import type {
  Allergen,
  AllergenDataStatus as PrismaAllergenDataStatus,
  City,
  Diet,
  Prisma,
  RestaurantCuisine,
  VegType,
} from '../generated/prisma/client.js';

export const CUISINE_TO_DOMAIN: Readonly<Record<RestaurantCuisine, string>> = {
  BIRYANI: 'Biryani',
  CHINESE: 'Chinese',
  DESSERTS: 'Desserts',
  HEALTHY: 'Healthy',
  NORTH_INDIAN: 'North Indian',
  SEAFOOD: 'Seafood',
  SOUTH_INDIAN: 'South Indian',
  STREET_FOOD: 'Street Food',
};

export const ALLERGEN_TO_DOMAIN: Readonly<Record<Allergen, CanonicalAllergen>> = {
  DAIRY: 'dairy',
  EGG: 'egg',
  GLUTEN: 'gluten',
  PEANUT: 'peanut',
  SHELLFISH: 'shellfish',
  SOY: 'soy',
  TREE_NUT: 'tree_nut',
};

export const ALLERGEN_TO_PRISMA: Readonly<Record<CanonicalAllergen, Allergen>> = {
  dairy: 'DAIRY',
  egg: 'EGG',
  gluten: 'GLUTEN',
  peanut: 'PEANUT',
  shellfish: 'SHELLFISH',
  soy: 'SOY',
  tree_nut: 'TREE_NUT',
};

export type DishWithAllergens = Prisma.DishGetPayload<{
  include: { allergens: true };
}>;

export type RestaurantWithDishes = Prisma.RestaurantGetPayload<{
  include: { dishes: { include: { allergens: true } } };
}>;

export function mapDietToDomain(diet: Diet): ProfileDiet {
  switch (diet) {
    case 'VEG':
      return 'VEG';
    case 'JAIN':
      return 'JAIN';
    case 'EGGETARIAN':
      return 'EGGETARIAN';
    case 'NONVEG':
      return 'NONVEG';
  }
}

export function mapVegTypeToDomain(vegType: VegType): DishVegType {
  switch (vegType) {
    case 'VEG':
      return 'VEG';
    case 'EGG':
      return 'EGG';
    case 'NONVEG':
      return 'NONVEG';
  }
}

export function mapAllergenStatusToDomain(status: PrismaAllergenDataStatus): AllergenDataStatus {
  switch (status) {
    case 'KNOWN':
      return 'KNOWN';
    case 'UNKNOWN':
      return 'UNKNOWN';
  }
}

export function mapAllergenRowsToDomain(
  rows: readonly { allergen: Allergen }[],
): CanonicalAllergen[] {
  const present = new Set(rows.map((row) => ALLERGEN_TO_DOMAIN[row.allergen]));
  return CANONICAL_ALLERGENS.filter((allergen) => present.has(allergen));
}

export function mapCityRow(row: City): CitySummary {
  return {
    name: row.name,
    centroidLat: Number(row.centroidLat),
    centroidLng: Number(row.centroidLng),
    timezone: row.timezone,
  };
}

export function mapDishRow(row: DishWithAllergens): CatalogueDish {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    name: row.name,
    vegType: mapVegTypeToDomain(row.vegType),
    jainFriendly: row.jainFriendly,
    spiceLevel: row.spiceLevel,
    allergenDataStatus: mapAllergenStatusToDomain(row.allergenDataStatus),
    allergens: mapAllergenRowsToDomain(row.allergens),
    pricePaise: row.pricePaise,
    prepMinutes: row.prepMinutes,
    rating: Number(row.rating),
  };
}

export function mapRestaurantRow(row: RestaurantWithDishes): CatalogueRestaurant {
  return {
    id: row.id,
    name: row.name,
    cityName: row.cityName,
    cuisine: CUISINE_TO_DOMAIN[row.cuisine],
    description: row.description,
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
    isOpen: row.isOpen,
    priceBand: row.priceBand,
    dishes: row.dishes.map((dish) => mapDishRow(dish)),
  };
}
