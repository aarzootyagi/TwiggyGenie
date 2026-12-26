import { describe, expect, it } from 'vitest';
import {
  DomainError,
  computeDishEtaForProfile,
  computeTravelMinutes,
  filterMenuForProfile,
  searchRestaurantsForProfile,
  type CatalogueDish,
  type CatalogueProfile,
  type CatalogueRestaurant,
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

const destination = { lat: 12.97, lng: 77.59 };

function dish(overrides: Partial<CatalogueDish> & { id: string }): CatalogueDish {
  return {
    restaurantId: 'R001',
    name: 'Dish',
    vegType: 'VEG',
    jainFriendly: false,
    spiceLevel: 2,
    allergenDataStatus: 'KNOWN',
    allergens: [],
    pricePaise: 15000,
    prepMinutes: 10,
    rating: 4.0,
    ...overrides,
  };
}

const restaurant: CatalogueRestaurant = {
  id: 'R001',
  name: 'Spice Garden',
  cityName: 'Bengaluru',
  cuisine: 'North Indian',
  description: 'untrusted description',
  lat: 12.97,
  lng: 77.59,
  rating: 4.5,
  isOpen: true,
  priceBand: 2,
  dishes: [
    dish({
      id: 'D0001',
      name: 'Paneer Tikka',
      allergenDataStatus: 'KNOWN',
      allergens: ['dairy'],
      pricePaise: 25000,
      prepMinutes: 10,
      spiceLevel: 3,
      rating: 4.2,
    }),
    dish({
      id: 'D0002',
      name: 'Egg Curry',
      vegType: 'EGG',
      jainFriendly: false,
      allergens: ['egg'],
      pricePaise: 18000,
      prepMinutes: 20,
      spiceLevel: 4,
      rating: 4.6,
    }),
    dish({
      id: 'D0003',
      name: 'Peanut Chaat',
      allergens: ['peanut'],
      pricePaise: 9000,
      prepMinutes: 12,
      spiceLevel: 1,
      rating: 3.8,
    }),
    dish({
      id: 'D0004',
      name: 'Mystery Curry',
      allergenDataStatus: 'UNKNOWN',
      allergens: [],
      pricePaise: 12000,
      prepMinutes: 15,
      spiceLevel: 2,
      rating: 4.1,
    }),
    dish({
      id: 'D0005',
      name: 'Chicken Biryani',
      vegType: 'NONVEG',
      pricePaise: 30000,
      prepMinutes: 30,
      spiceLevel: 5,
      rating: 4.8,
    }),
    dish({
      id: 'D0006',
      name: 'Jain Dal',
      jainFriendly: true,
      pricePaise: 10000,
      prepMinutes: 18,
      spiceLevel: 0,
      rating: 4.3,
    }),
  ],
};

const otherRestaurant: CatalogueRestaurant = {
  ...restaurant,
  id: 'R002',
  name: 'Another Place',
  cuisine: 'Chinese',
  rating: 4.8,
  dishes: [
    dish({ id: 'D0010', restaurantId: 'R002', name: 'Noodles', pricePaise: 14000, prepMinutes: 8 }),
  ],
};

const closedRestaurant: CatalogueRestaurant = {
  ...restaurant,
  id: 'R003',
  name: 'Closed Place',
  isOpen: false,
};

const profile: CatalogueProfile = {
  cityName: 'Bengaluru',
  diet: 'VEG',
  allergens: [],
  defaultBudgetPaise: 50000,
};

describe('catalogue menu filtering', () => {
  it('ignores discovery budget only while retaining vegetarian dish filtering', () => {
    const result = filterMenuForProfile({
      restaurant,
      profile: { ...profile, defaultBudgetPaise: 1_000 },
      destination,
      filters: { ignoreBudget: true },
    });

    expect(result.dishes.length).toBeGreaterThan(0);
    expect(result.dishes.every((item) => item.vegType === 'VEG')).toBe(true);
    expect(result.dishes.some((item) => item.pricePaise > 1_000)).toBe(true);
  });

  it('filters dishes by profile diet, allergens, unknown metadata, and budget', () => {
    const result = filterMenuForProfile({
      restaurant,
      profile,
      destination,
    });
    expect(result.restaurant).toEqual({
      id: 'R001',
      name: 'Spice Garden',
      cityName: 'Bengaluru',
      cuisine: 'North Indian',
      rating: 4.5,
      isOpen: true,
      priceBand: 2,
    });
    expect(result.dishes.map((item) => item.id)).toEqual(['D0001', 'D0003', 'D0004', 'D0006']);
    expect(result.eligibleDishCount).toBe(4);
    expect(result.dishes.map((item) => item.etaMinutes)).toEqual([11, 13, 16, 19]);
    expect(result.dishes[0]).not.toHaveProperty('description');

    const peanutAllergic = filterMenuForProfile({
      restaurant,
      profile: { ...profile, allergens: ['peanut'] },
      destination,
    });
    expect(peanutAllergic.dishes.map((item) => item.id)).toEqual(['D0001', 'D0006']);

    const dairyAllergic = filterMenuForProfile({
      restaurant,
      profile: { ...profile, allergens: ['dairy'] },
      destination,
    });
    expect(dairyAllergic.dishes.map((item) => item.id)).toEqual(['D0003', 'D0006']);

    const jain = filterMenuForProfile({
      restaurant,
      profile: { ...profile, diet: 'JAIN' },
      destination,
    });
    expect(jain.dishes.map((item) => item.id)).toEqual(['D0006']);

    const eggetarian = filterMenuForProfile({
      restaurant,
      profile: { ...profile, diet: 'EGGETARIAN' },
      destination,
    });
    expect(eggetarian.dishes.map((item) => item.id)).toContain('D0002');

    const nonveg = filterMenuForProfile({
      restaurant,
      profile: { ...profile, diet: 'NONVEG' },
      destination,
    });
    expect(nonveg.dishes.map((item) => item.id)).toContain('D0005');

    const lowBudget = filterMenuForProfile({
      restaurant,
      profile: { ...profile, defaultBudgetPaise: 10000 },
      destination,
    });
    expect(lowBudget.dishes.map((item) => item.id)).toEqual(['D0003', 'D0006']);
  });

  it('allows explicit temporary search and menu budgets above the saved profile budget', () => {
    const lowBudgetProfile = { ...profile, defaultBudgetPaise: 10_000 };
    const searched = searchRestaurantsForProfile({
      profile: lowBudgetProfile,
      restaurants: [restaurant],
      destination,
      filters: { maxBudgetRupees: 300 },
    });
    const menu = filterMenuForProfile({
      restaurant,
      profile: lowBudgetProfile,
      destination,
      filters: { maxDishPriceRupees: 300 },
    });

    expect(searched.length).toBeGreaterThan(0);
    expect(menu.dishes.length).toBeGreaterThan(0);
    expect(menu.dishes.every((dish) => dish.pricePaise <= 30_000)).toBe(true);
  });

  it('applies query, price, spice, rating, Jain, ETA, and limit filters', () => {
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { query: '  paneer ' },
      }).dishes.map((item) => item.id),
    ).toEqual(['D0001']);
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { maxDishPriceRupees: 120 },
      }).dishes.map((item) => item.id),
    ).toEqual(['D0003', 'D0004', 'D0006']);
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { minSpiceLevel: 3 },
      }).dishes.map((item) => item.id),
    ).toEqual(['D0001']);
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { maxSpiceLevel: 1 },
      }).dishes.map((item) => item.id),
    ).toEqual(['D0003', 'D0006']);
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { minRating: 4.1 },
      }).dishes.map((item) => item.id),
    ).toEqual(['D0001', 'D0004', 'D0006']);
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { jainFriendly: true },
      }).dishes.map((item) => item.id),
    ).toEqual(['D0006']);
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { maxEtaMinutes: 15 },
      }).dishes.map((item) => item.id),
    ).toEqual(['D0001', 'D0003']);
    expect(
      filterMenuForProfile({
        restaurant,
        profile,
        destination,
        filters: { limit: 2 },
      }),
    ).toMatchObject({
      dishes: [{ id: 'D0001' }, { id: 'D0003' }],
      eligibleDishCount: 4,
    });
  });

  it('rejects closed restaurants and invalid filters', () => {
    expectDomainError(
      () => filterMenuForProfile({ restaurant: closedRestaurant, profile, destination }),
      'RESTAURANT_CLOSED',
    );
    const invalidFilters = [
      { query: 'x'.repeat(101) },
      { maxDishPriceRupees: 0 },
      { maxEtaMinutes: 0 },
      { maxEtaMinutes: 181 },
      { minSpiceLevel: 6 },
      { maxSpiceLevel: -1 },
      { minSpiceLevel: 4, maxSpiceLevel: 2 },
      { minRating: 5.1 },
      { limit: 51 },
      { limit: 1.5 },
    ];
    for (const filters of invalidFilters) {
      expectDomainError(
        () => filterMenuForProfile({ restaurant, profile, destination, filters }),
        'INVALID_ARGUMENT',
      );
    }
  });
});

describe('catalogue restaurant search', () => {
  it('finds Delhi restaurants with eligible vegetarian dishes without using the saved budget', () => {
    const delhiRestaurant = { ...restaurant, cityName: 'Delhi' };
    const constrainedProfile = { ...profile, defaultBudgetPaise: 1_000 };

    const defaultBudgetResults = searchRestaurantsForProfile({
      profile: constrainedProfile,
      restaurants: [delhiRestaurant],
      destination,
      filters: { city: 'Delhi', query: 'vegetarian restaurants' },
    });
    const noBudgetResults = searchRestaurantsForProfile({
      profile: constrainedProfile,
      restaurants: [delhiRestaurant],
      destination,
      filters: { city: 'Delhi', query: 'vegetarian restaurants', ignoreBudget: true },
    });

    expect(defaultBudgetResults).toEqual([]);
    expect(noBudgetResults).toHaveLength(1);
    expect(noBudgetResults[0]?.restaurant.cityName).toBe('Delhi');
    expect(noBudgetResults[0]?.restaurant.matchingDishCount).toBe(
      delhiRestaurant.dishes.filter((item) => item.vegType === 'VEG').length,
    );
    expect('isVegetarian' in delhiRestaurant).toBe(false);
  });

  it('filters city, open status, rating, cuisine, query, dish eligibility, and sorts by rating', () => {
    const results = searchRestaurantsForProfile({
      profile,
      restaurants: [restaurant, otherRestaurant, closedRestaurant],
      destination,
    });
    expect(results.map((item) => item.restaurant.id)).toEqual(['R002', 'R001']);
    expect(results[0]?.restaurant).toMatchObject({
      id: 'R002',
      matchingDishCount: 1,
      minimumDishPricePaise: 14000,
      minimumEtaMinutes: 9,
    });
    expect(results[1]?.restaurant.matchingDishCount).toBe(4);

    expect(
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant, otherRestaurant],
        destination,
        filters: { cuisine: 'chinese' },
      }).map((item) => item.restaurant.id),
    ).toEqual(['R002']);

    expect(
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant, otherRestaurant],
        destination,
        filters: { query: 'garden' },
      }).map((item) => item.restaurant.id),
    ).toEqual(['R001']);

    expect(
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant, otherRestaurant],
        destination,
        filters: { minRating: 4.7 },
      }).map((item) => item.restaurant.id),
    ).toEqual(['R002']);

    expect(
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant, otherRestaurant],
        destination,
        filters: { maxDishPriceRupees: 80 },
      }),
    ).toEqual([]);

    expect(
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant, otherRestaurant],
        destination,
        filters: { maxBudgetRupees: 80 },
      }),
    ).toEqual([]);

    expect(
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant, otherRestaurant],
        destination,
        filters: { maxEtaMinutes: 10 },
      }).map((item) => item.restaurant.id),
    ).toEqual(['R002']);

    expect(
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant, otherRestaurant],
        destination,
        filters: { limit: 1 },
      }).map((item) => item.restaurant.id),
    ).toEqual(['R002']);
  });

  it('allows an explicit search budget to differ from the saved profile budget', () => {
    const expensiveRestaurant: CatalogueRestaurant = {
      ...otherRestaurant,
      dishes: [
        dish({
          id: 'D0011',
          restaurantId: 'R002',
          name: 'Expensive Plate',
          pricePaise: 45000,
          prepMinutes: 10,
        }),
      ],
    };
    const withProfileCap = searchRestaurantsForProfile({
      profile: { ...profile, defaultBudgetPaise: 40000 },
      restaurants: [expensiveRestaurant],
      destination,
    });
    expect(withProfileCap).toEqual([]);

    const withLargerRequest = searchRestaurantsForProfile({
      profile: { ...profile, defaultBudgetPaise: 40000 },
      restaurants: [expensiveRestaurant],
      destination,
      filters: { maxBudgetRupees: 900 },
    });
    expect(withLargerRequest).toHaveLength(1);

    const withProfileEnough = searchRestaurantsForProfile({
      profile: { ...profile, defaultBudgetPaise: 50000 },
      restaurants: [expensiveRestaurant],
      destination,
    });
    expect(withProfileEnough).toHaveLength(1);
    expect(withProfileEnough[0]?.restaurant.minimumDishPricePaise).toBe(45000);
  });

  it('searches a requested catalogue city independently of the saved profile city', () => {
    const mumbaiRestaurant = { ...otherRestaurant, cityName: 'Mumbai' };
    const result = searchRestaurantsForProfile({
      profile,
      restaurants: [restaurant, mumbaiRestaurant],
      destination,
      filters: { city: 'Mumbai' },
    });
    expect(result.map((item) => item.restaurant.cityName)).toEqual(['Mumbai']);
    expect(() =>
      searchRestaurantsForProfile({
        profile,
        restaurants: [restaurant],
        destination,
        filters: { city: 'Bengaluru' },
      }),
    ).not.toThrow();
    expectDomainError(
      () =>
        searchRestaurantsForProfile({
          profile,
          restaurants: [restaurant],
          destination,
          filters: { limit: 21 },
        }),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () =>
        searchRestaurantsForProfile({
          profile,
          restaurants: [restaurant],
          destination,
          filters: { maxBudgetRupees: 0 },
        }),
      'INVALID_ARGUMENT',
    );
  });

  it('computes dish ETA from prep plus deterministic travel time', () => {
    expect(computeDishEtaForProfile(restaurant, destination, [10, 25, 15])).toBe(
      25 + computeTravelMinutes(restaurant, destination),
    );
    expect(computeDishEtaForProfile(restaurant, destination, 12)).toBe(
      12 + computeTravelMinutes(restaurant, destination),
    );
    expectDomainError(() => computeDishEtaForProfile(restaurant, destination, []), 'CART_EMPTY');
  });
});
