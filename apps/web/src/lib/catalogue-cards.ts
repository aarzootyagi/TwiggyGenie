export interface CardRestaurant {
  id: string;
  name: string;
  cuisine: string;
  cityName: string;
  rating: number;
  isOpen: boolean;
  matchingDishCount?: number;
  etaMinutes?: number;
}

export interface CardDish {
  id: string;
  name: string;
  pricePaise: number;
  etaMinutes: number;
  spiceLevel: number;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[];
  allergenDataStatus: 'KNOWN' | 'UNKNOWN';
  rating: number;
  prepMinutes: number;
}

export interface CardLimits {
  maxBudgetRupees?: number;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  ignoreBudget?: boolean;
}

export interface CardGroup {
  restaurant: CardRestaurant;
  dishes: CardDish[];
  limits?: CardLimits;
  menuLoaded: boolean;
}

export function catalogueDisplayName(name: string): string {
  return name.replace(/^Demo\s+/i, '');
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function restaurantFrom(value: unknown): CardRestaurant | undefined {
  const source = record(value);
  if (
    typeof source.id !== 'string' ||
    typeof source.name !== 'string' ||
    typeof source.cuisine !== 'string' ||
    typeof source.cityName !== 'string' ||
    typeof source.rating !== 'number' ||
    typeof source.isOpen !== 'boolean'
  ) {
    return undefined;
  }
  return {
    id: source.id,
    name: catalogueDisplayName(source.name),
    cuisine: source.cuisine,
    cityName: source.cityName,
    rating: source.rating,
    isOpen: source.isOpen,
    ...(typeof source.matchingDishCount === 'number'
      ? { matchingDishCount: source.matchingDishCount }
      : {}),
  };
}

function dishesFrom(value: unknown): CardDish[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): CardDish[] => {
    const dish = record(item);
    if (
      typeof dish.id !== 'string' ||
      typeof dish.name !== 'string' ||
      typeof dish.pricePaise !== 'number' ||
      typeof dish.etaMinutes !== 'number' ||
      typeof dish.spiceLevel !== 'number' ||
      typeof dish.vegType !== 'string' ||
      typeof dish.jainFriendly !== 'boolean' ||
      !Array.isArray(dish.allergens) ||
      (dish.allergenDataStatus !== 'KNOWN' && dish.allergenDataStatus !== 'UNKNOWN') ||
      typeof dish.rating !== 'number' ||
      typeof dish.prepMinutes !== 'number'
    ) {
      return [];
    }
    return [
      {
        id: dish.id,
        name: catalogueDisplayName(dish.name),
        pricePaise: dish.pricePaise,
        etaMinutes: dish.etaMinutes,
        spiceLevel: dish.spiceLevel,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        allergens: dish.allergens.filter(
          (allergen): allergen is string => typeof allergen === 'string',
        ),
        allergenDataStatus: dish.allergenDataStatus,
        rating: dish.rating,
        prepMinutes: dish.prepMinutes,
      },
    ];
  });
}

export function restaurantCardsFromSearch(
  result: Record<string, unknown>,
  limits?: CardLimits,
): CardGroup[] {
  if (!Array.isArray(result.restaurants)) return [];
  return result.restaurants.flatMap((value): CardGroup[] => {
    const match = record(value);
    const restaurant = restaurantFrom(match.restaurant);
    if (!restaurant) return [];
    const etaMinutes = typeof match.etaMinutes === 'number' ? match.etaMinutes : undefined;
    return [
      {
        restaurant: { ...restaurant, ...(etaMinutes === undefined ? {} : { etaMinutes }) },
        dishes: [],
        menuLoaded: false,
        ...(limits ? { limits } : {}),
      },
    ];
  });
}

export function menuCardFromResult(
  result: Record<string, unknown>,
  limits?: CardLimits,
): CardGroup | undefined {
  const restaurant = restaurantFrom(result.restaurant);
  if (!restaurant) return undefined;
  return {
    restaurant,
    dishes: dishesFrom(result.dishes),
    menuLoaded: true,
    ...(limits ? { limits } : {}),
  };
}

export function mergeRestaurantCards(groups: CardGroup[], incoming: CardGroup[]): CardGroup[] {
  const merged = [...groups];
  for (const card of incoming) {
    const index = merged.findIndex((group) => group.restaurant.id === card.restaurant.id);
    if (index < 0) {
      merged.push(card);
    } else if (!merged[index]?.menuLoaded) {
      merged[index] = card;
    }
  }
  return merged;
}

export function mergeMenuCard(groups: CardGroup[], menu: CardGroup): CardGroup[] {
  const index = groups.findIndex((group) => group.restaurant.id === menu.restaurant.id);
  if (index < 0) return [...groups, menu];
  return groups.map((group, current) => (current === index ? { ...group, ...menu } : group));
}
