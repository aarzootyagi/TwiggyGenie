import { isDeepStrictEqual } from 'node:util';
import type { Prisma, PrismaClient } from './generated/prisma/client.js';

const DEMO_RESTAURANTS: Prisma.RestaurantCreateManyInput[] = [
  {
    id: 'R901',
    name: 'Demo Fable Fern Kitchen',
    cityName: 'Bengaluru',
    cuisine: 'SOUTH_INDIAN',
    description: 'Fictional demo catalogue entry. Not a real restaurant.',
    lat: '12.971600',
    lng: '77.594600',
    rating: '4.4',
    openHoursRaw: '10:00-22:00',
    openMinutes: 600,
    closeMinutes: 1320,
    isOpen: true,
    priceBand: 2,
  },
  {
    id: 'R902',
    name: 'Demo Marigold Millet House',
    cityName: 'Bengaluru',
    cuisine: 'HEALTHY',
    description: 'Fictional demo catalogue entry. Not a real restaurant.',
    lat: '12.963400',
    lng: '77.585500',
    rating: '4.5',
    openHoursRaw: '10:00-22:00',
    openMinutes: 600,
    closeMinutes: 1320,
    isOpen: true,
    priceBand: 2,
  },
  {
    id: 'R903',
    name: 'Demo Paper Lantern Garden',
    cityName: 'Bengaluru',
    cuisine: 'CHINESE',
    description: 'Fictional demo catalogue entry. Not a real restaurant.',
    lat: '12.978900',
    lng: '77.601200',
    rating: '4.3',
    openHoursRaw: '10:00-22:00',
    openMinutes: 600,
    closeMinutes: 1320,
    isOpen: true,
    priceBand: 2,
  },
];

const DEMO_DISHES = [
  {
    id: 'D9001',
    restaurantId: 'R901',
    name: 'Demo Garden Millet Bowl',
    vegType: 'VEG',
    jainFriendly: true,
    spiceLevel: 1,
    allergens: ['SOY'],
    pricePaise: 12900,
    prepMinutes: 14,
    rating: '4.4',
  },
  {
    id: 'D9002',
    restaurantId: 'R901',
    name: 'Demo Pepper Paneer Dosa',
    vegType: 'VEG',
    jainFriendly: false,
    spiceLevel: 3,
    allergens: ['DAIRY', 'GLUTEN'],
    pricePaise: 14900,
    prepMinutes: 18,
    rating: '4.5',
  },
  {
    id: 'D9003',
    restaurantId: 'R901',
    name: 'Demo Lemon Rice Plate',
    vegType: 'VEG',
    jainFriendly: true,
    spiceLevel: 1,
    allergens: [],
    pricePaise: 9900,
    prepMinutes: 12,
    rating: '4.2',
  },
  {
    id: 'D9004',
    restaurantId: 'R901',
    name: 'Demo Tomato Lentil Idli',
    vegType: 'VEG',
    jainFriendly: true,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 10900,
    prepMinutes: 15,
    rating: '4.3',
  },
  {
    id: 'D9005',
    restaurantId: 'R902',
    name: 'Demo Spinach Corn Flatbread',
    vegType: 'VEG',
    jainFriendly: false,
    spiceLevel: 1,
    allergens: ['DAIRY', 'GLUTEN'],
    pricePaise: 13900,
    prepMinutes: 16,
    rating: '4.4',
  },
  {
    id: 'D9006',
    restaurantId: 'R902',
    name: 'Demo Chickpea Rice Bowl',
    vegType: 'VEG',
    jainFriendly: true,
    spiceLevel: 2,
    allergens: [],
    pricePaise: 12900,
    prepMinutes: 15,
    rating: '4.5',
  },
  {
    id: 'D9007',
    restaurantId: 'R902',
    name: 'Demo Tofu Garden Roll',
    vegType: 'VEG',
    jainFriendly: false,
    spiceLevel: 2,
    allergens: ['GLUTEN', 'SOY'],
    pricePaise: 15900,
    prepMinutes: 17,
    rating: '4.3',
  },
  {
    id: 'D9008',
    restaurantId: 'R902',
    name: 'Demo Paneer Jeera Plate',
    vegType: 'VEG',
    jainFriendly: false,
    spiceLevel: 2,
    allergens: ['DAIRY'],
    pricePaise: 16900,
    prepMinutes: 19,
    rating: '4.6',
  },
  {
    id: 'D9009',
    restaurantId: 'R903',
    name: 'Demo Tofu Vegetable Noodles',
    vegType: 'VEG',
    jainFriendly: false,
    spiceLevel: 2,
    allergens: ['GLUTEN', 'SOY'],
    pricePaise: 15900,
    prepMinutes: 17,
    rating: '4.4',
  },
  {
    id: 'D9010',
    restaurantId: 'R903',
    name: 'Demo Ginger Greens Rice',
    vegType: 'VEG',
    jainFriendly: true,
    spiceLevel: 1,
    allergens: [],
    pricePaise: 11900,
    prepMinutes: 14,
    rating: '4.2',
  },
  {
    id: 'D9011',
    restaurantId: 'R903',
    name: 'Demo Sweet Pepper Tofu',
    vegType: 'VEG',
    jainFriendly: false,
    spiceLevel: 2,
    allergens: ['SOY'],
    pricePaise: 17900,
    prepMinutes: 18,
    rating: '4.5',
  },
  {
    id: 'D9012',
    restaurantId: 'R903',
    name: 'Demo Garden Vegetable Soup',
    vegType: 'VEG',
    jainFriendly: true,
    spiceLevel: 0,
    allergens: [],
    pricePaise: 10900,
    prepMinutes: 12,
    rating: '4.3',
  },
] as const;

type DemoDish = (typeof DEMO_DISHES)[number];

function restaurantSnapshot(row: {
  id: string;
  name: string;
  cityName: string;
  cuisine: string;
  description: string;
  lat: { toNumber(): number };
  lng: { toNumber(): number };
  rating: { toNumber(): number };
  openHoursRaw: string;
  openMinutes: number | null;
  closeMinutes: number | null;
  isOpen: boolean;
  priceBand: number;
}) {
  return {
    id: row.id,
    name: row.name,
    cityName: row.cityName,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat.toNumber(),
    lng: row.lng.toNumber(),
    rating: row.rating.toNumber(),
    openHoursRaw: row.openHoursRaw,
    openMinutes: row.openMinutes,
    closeMinutes: row.closeMinutes,
    isOpen: row.isOpen,
    priceBand: row.priceBand,
  };
}

function expectedRestaurantSnapshot(row: Prisma.RestaurantCreateManyInput) {
  return {
    ...row,
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
  };
}

function dishSnapshot(row: {
  id: string;
  restaurantId: string;
  name: string;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  allergenDataStatus: string;
  sourceAllergensRaw: unknown;
  pricePaise: number;
  prepMinutes: number;
  rating: { toNumber(): number };
  allergens: Array<{ allergen: string }>;
}) {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    name: row.name,
    vegType: row.vegType,
    jainFriendly: row.jainFriendly,
    spiceLevel: row.spiceLevel,
    allergenDataStatus: row.allergenDataStatus,
    sourceAllergensRaw: row.sourceAllergensRaw,
    pricePaise: row.pricePaise,
    prepMinutes: row.prepMinutes,
    rating: row.rating.toNumber(),
    allergens: row.allergens.map(({ allergen }) => allergen).sort(),
  };
}

function expectedDishSnapshot(row: DemoDish) {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    name: row.name,
    vegType: row.vegType,
    jainFriendly: row.jainFriendly,
    spiceLevel: row.spiceLevel,
    allergenDataStatus: 'KNOWN',
    sourceAllergensRaw: [...row.allergens],
    pricePaise: row.pricePaise,
    prepMinutes: row.prepMinutes,
    rating: Number(row.rating),
    allergens: [...row.allergens].sort(),
  };
}

function assertSeedRowsMatch(
  restaurants: Parameters<typeof restaurantSnapshot>[0][],
  dishes: Parameters<typeof dishSnapshot>[0][],
): void {
  const restaurantById = new Map(restaurants.map((row) => [row.id, row]));
  for (const expected of DEMO_RESTAURANTS) {
    const actual = restaurantById.get(expected.id);
    if (
      actual === undefined ||
      !isDeepStrictEqual(restaurantSnapshot(actual), expectedRestaurantSnapshot(expected))
    ) {
      throw new Error(`Demo seed ID conflict for restaurant ${expected.id}; no rows were updated.`);
    }
  }

  const dishById = new Map(dishes.map((row) => [row.id, row]));
  for (const expected of DEMO_DISHES) {
    const actual = dishById.get(expected.id);
    if (
      actual === undefined ||
      !isDeepStrictEqual(dishSnapshot(actual), expectedDishSnapshot(expected))
    ) {
      throw new Error(`Demo seed ID conflict for dish ${expected.id}; no rows were updated.`);
    }
  }
}

export interface DemoCatalogueSeedResult {
  restaurantsCreated: number;
  dishesCreated: number;
  allergenLinksCreated: number;
}

export async function seedDemoCatalogue(prisma: PrismaClient): Promise<DemoCatalogueSeedResult> {
  return prisma.$transaction(
    async (tx) => {
      const city = await tx.city.findUnique({
        where: { name: 'Bengaluru' },
        select: { name: true },
      });
      if (city === null) {
        throw new Error('Demo catalogue seed requires the existing Bengaluru city row.');
      }

      const restaurantIds = DEMO_RESTAURANTS.map(({ id }) => id);
      const dishIds = DEMO_DISHES.map(({ id }) => id);
      const existingRestaurants = await tx.restaurant.findMany({
        where: { id: { in: restaurantIds } },
      });
      const existingDishes = await tx.dish.findMany({
        where: { id: { in: dishIds } },
        include: { allergens: { select: { allergen: true } } },
      });

      for (const row of existingRestaurants) {
        const expected = DEMO_RESTAURANTS.find(({ id }) => id === row.id);
        if (
          expected === undefined ||
          !isDeepStrictEqual(restaurantSnapshot(row), expectedRestaurantSnapshot(expected))
        ) {
          throw new Error(`Demo seed ID conflict for restaurant ${row.id}; no rows were updated.`);
        }
      }
      for (const row of existingDishes) {
        const expected = DEMO_DISHES.find(({ id }) => id === row.id);
        if (
          expected === undefined ||
          !isDeepStrictEqual(dishSnapshot(row), expectedDishSnapshot(expected))
        ) {
          throw new Error(`Demo seed ID conflict for dish ${row.id}; no rows were updated.`);
        }
      }

      const restaurants = await tx.restaurant.createMany({
        data: DEMO_RESTAURANTS,
        skipDuplicates: true,
      });
      const dishes = await tx.dish.createMany({
        data: DEMO_DISHES.map(({ allergens: _allergens, ...dish }) => ({
          ...dish,
          allergenDataStatus: 'KNOWN',
          sourceAllergensRaw: [..._allergens],
        })),
        skipDuplicates: true,
      });
      const allergenLinks = await tx.dishAllergen.createMany({
        data: DEMO_DISHES.flatMap(({ id, allergens }) =>
          allergens.map((allergen) => ({ dishId: id, allergen })),
        ),
        skipDuplicates: true,
      });

      const storedRestaurants = await tx.restaurant.findMany({
        where: { id: { in: restaurantIds } },
      });
      const storedDishes = await tx.dish.findMany({
        where: { id: { in: dishIds } },
        include: { allergens: { select: { allergen: true } } },
      });
      assertSeedRowsMatch(storedRestaurants, storedDishes);

      return {
        restaurantsCreated: restaurants.count,
        dishesCreated: dishes.count,
        allergenLinksCreated: allergenLinks.count,
      };
    },
    { timeout: 15_000 },
  );
}
