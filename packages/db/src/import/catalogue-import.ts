import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import {
  EXPECTED_CITY_COUNT,
  EXPECTED_DISHES_PER_RESTAURANT,
  EXPECTED_DISH_COUNT,
  EXPECTED_RESTAURANT_COUNT,
  fetchDatasetArchive,
  loadCatalogueDataset,
  type DatasetLoadOptions,
  type ImportWarning,
  type LoadedCatalogueDataset,
  type NormalizedCity,
  type NormalizedDish,
  type NormalizedRestaurant,
} from './dataset.js';

const ALLERGEN_ENUM = {
  dairy: 'DAIRY',
  egg: 'EGG',
  gluten: 'GLUTEN',
  peanut: 'PEANUT',
  shellfish: 'SHELLFISH',
  soy: 'SOY',
  tree_nut: 'TREE_NUT',
} as const;

const ALLERGEN_ENUM_VALUES = new Set<string>(Object.values(ALLERGEN_ENUM));

// Raw SQL targets PostgreSQL enum labels, which differ from Prisma's internal
// enum keys where the schema uses @map.
const RESTAURANT_CUISINE_DB_LABEL = {
  BIRYANI: 'Biryani',
  CHINESE: 'Chinese',
  DESSERTS: 'Desserts',
  HEALTHY: 'Healthy',
  NORTH_INDIAN: 'North Indian',
  SEAFOOD: 'Seafood',
  SOUTH_INDIAN: 'South Indian',
  STREET_FOOD: 'Street Food',
} as const;

const VEG_TYPE_DB_LABEL = {
  VEG: 'veg',
  EGG: 'egg',
  NONVEG: 'nonveg',
} as const;

export interface CatalogueImportOptions {
  dataset?: LoadedCatalogueDataset;
  datasetOptions?: DatasetLoadOptions;
  startedAt?: Date;
}

export interface CatalogueImportReport {
  importId: string;
  sourceUrl: string;
  archiveSha256: string;
  sourceChecksumVerified: boolean;
  cityCount: number;
  restaurantCount: number;
  dishCount: number;
  dishAllergenCount: number;
  knownAllergenDishCount: number;
  unknownAllergenDishCount: number;
  warnings: ImportWarning[];
  startedAt: Date;
  completedAt: Date;
}

function assertDatasetIntegrity(dataset: LoadedCatalogueDataset): void {
  if (dataset.cities.length !== EXPECTED_CITY_COUNT) {
    throw new Error(`Expected ${EXPECTED_CITY_COUNT} cities, received ${dataset.cities.length}.`);
  }
  if (dataset.restaurants.length !== EXPECTED_RESTAURANT_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_RESTAURANT_COUNT} restaurants, received ${dataset.restaurants.length}.`,
    );
  }
  if (dataset.dishes.length !== EXPECTED_DISH_COUNT) {
    throw new Error(`Expected ${EXPECTED_DISH_COUNT} dishes, received ${dataset.dishes.length}.`);
  }
  if (!/^[0-9a-f]{64}$/.test(dataset.archiveSha256)) {
    throw new Error('Dataset archive SHA-256 must be 64 lowercase hexadecimal characters.');
  }

  const cityNames = new Set<string>();
  for (const city of dataset.cities) {
    if (city.restaurantCount !== 20) {
      throw new Error(`City ${city.name} must contain 20 restaurants.`);
    }
    if (cityNames.has(city.name)) {
      throw new Error(`Duplicate city ${city.name}.`);
    }
    cityNames.add(city.name);
  }

  const restaurantIds = new Set<string>();
  for (const restaurant of dataset.restaurants) {
    if (restaurantIds.has(restaurant.id)) {
      throw new Error(`Duplicate restaurant ID ${restaurant.id}.`);
    }
    if (!cityNames.has(restaurant.cityName)) {
      throw new Error(
        `Restaurant ${restaurant.id} references unknown city ${restaurant.cityName}.`,
      );
    }
    if (
      !Number.isInteger(restaurant.priceBand) ||
      restaurant.priceBand < 1 ||
      restaurant.priceBand > 4
    ) {
      throw new Error(`Restaurant ${restaurant.id} has an invalid priceBand.`);
    }
    restaurantIds.add(restaurant.id);
  }

  const dishIds = new Set<string>();
  const dishesPerRestaurant = new Map<string, number>();
  for (const dish of dataset.dishes) {
    if (dishIds.has(dish.id)) {
      throw new Error(`Duplicate dish ID ${dish.id}.`);
    }
    if (!restaurantIds.has(dish.restaurantId)) {
      throw new Error(`Dish ${dish.id} references unknown restaurant ${dish.restaurantId}.`);
    }
    if (!Number.isInteger(dish.pricePaise) || dish.pricePaise <= 0) {
      throw new Error(`Dish ${dish.id} has an invalid pricePaise.`);
    }
    if (!Number.isInteger(dish.prepMinutes) || dish.prepMinutes <= 0) {
      throw new Error(`Dish ${dish.id} has invalid prepMinutes.`);
    }
    for (const allergen of dish.allergens) {
      if (!ALLERGEN_ENUM_VALUES.has(ALLERGEN_ENUM[allergen])) {
        throw new Error(`Dish ${dish.id} has an invalid canonical allergen.`);
      }
    }
    if (dish.allergenDataStatus === 'KNOWN' && dish.allergens.length === 0) {
      const raw = dish.sourceAllergensRaw;
      if (dish.sourceAllergensPresent && raw !== null && (!Array.isArray(raw) || raw.length > 0)) {
        throw new Error(`Dish ${dish.id} is marked KNOWN despite unparsed allergen data.`);
      }
    }
    dishIds.add(dish.id);
    dishesPerRestaurant.set(
      dish.restaurantId,
      (dishesPerRestaurant.get(dish.restaurantId) ?? 0) + 1,
    );
  }

  for (const restaurantId of restaurantIds) {
    const count = dishesPerRestaurant.get(restaurantId) ?? 0;
    if (count !== EXPECTED_DISHES_PER_RESTAURANT) {
      throw new Error(
        `Restaurant ${restaurantId} must have ${EXPECTED_DISHES_PER_RESTAURANT} dishes, received ${count}.`,
      );
    }
  }

  const knownCount = dataset.dishes.filter((dish) => dish.allergenDataStatus === 'KNOWN').length;
  if (
    knownCount !== dataset.knownAllergenDishCount ||
    dataset.dishes.length - knownCount !== dataset.unknownAllergenDishCount
  ) {
    throw new Error('Dataset allergen status counts do not match the dish rows.');
  }
}

async function upsertCities(tx: Prisma.TransactionClient, cities: readonly NormalizedCity[]) {
  for (const city of cities) {
    await tx.city.upsert({
      where: { name: city.name },
      create: {
        name: city.name,
        centroidLat: city.centroidLat,
        centroidLng: city.centroidLng,
        timezone: city.timezone,
      },
      update: {
        centroidLat: city.centroidLat,
        centroidLng: city.centroidLng,
        timezone: city.timezone,
      },
    });
  }
}

async function upsertRestaurants(
  tx: Prisma.TransactionClient,
  restaurants: readonly NormalizedRestaurant[],
) {
  const CHUNK_SIZE = 150;
  for (let offset = 0; offset < restaurants.length; offset += CHUNK_SIZE) {
    const chunk = restaurants.slice(offset, offset + CHUNK_SIZE);
    const values = chunk.map(
      (restaurant) => Prisma.sql`(
        ${restaurant.id},
        ${restaurant.name},
        ${restaurant.cityName},
        ${RESTAURANT_CUISINE_DB_LABEL[restaurant.cuisine]}::"RestaurantCuisine",
        ${restaurant.description},
        ${restaurant.lat}::numeric,
        ${restaurant.lng}::numeric,
        ${restaurant.rating}::numeric,
        ${restaurant.openHoursRaw},
        ${restaurant.openMinutes},
        ${restaurant.closeMinutes},
        ${restaurant.isOpen},
        ${restaurant.priceBand},
        CURRENT_TIMESTAMP
      )`,
    );

    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "restaurants" (
        "id", "name", "cityName", "cuisine", "description",
        "lat", "lng", "rating", "openHoursRaw",
        "openMinutes", "closeMinutes", "isOpen", "priceBand", "updatedAt"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("id") DO UPDATE SET
        "name" = EXCLUDED."name",
        "cityName" = EXCLUDED."cityName",
        "cuisine" = EXCLUDED."cuisine",
        "description" = EXCLUDED."description",
        "lat" = EXCLUDED."lat",
        "lng" = EXCLUDED."lng",
        "rating" = EXCLUDED."rating",
        "openHoursRaw" = EXCLUDED."openHoursRaw",
        "openMinutes" = EXCLUDED."openMinutes",
        "closeMinutes" = EXCLUDED."closeMinutes",
        "isOpen" = EXCLUDED."isOpen",
        "priceBand" = EXCLUDED."priceBand",
        "updatedAt" = CURRENT_TIMESTAMP
    `);
  }
}

async function upsertDishes(tx: Prisma.TransactionClient, dishes: readonly NormalizedDish[]) {
  const CHUNK_SIZE = 150;
  for (let offset = 0; offset < dishes.length; offset += CHUNK_SIZE) {
    const chunk = dishes.slice(offset, offset + CHUNK_SIZE);
    const values = chunk.map((dish) => {
      const rawAllergensJson = dish.sourceAllergensPresent
        ? JSON.stringify(dish.sourceAllergensRaw ?? null)
        : null;
      return Prisma.sql`(
        ${dish.id},
        ${dish.restaurantId},
        ${dish.name},
        ${VEG_TYPE_DB_LABEL[dish.vegType]}::"VegType",
        ${dish.jainFriendly},
        ${dish.spiceLevel},
        ${dish.allergenDataStatus}::"AllergenDataStatus",
        ${rawAllergensJson}::jsonb,
        ${dish.pricePaise},
        ${dish.prepMinutes},
        ${dish.rating}::numeric,
        CURRENT_TIMESTAMP
      )`;
    });

    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "dishes" (
        "id", "restaurantId", "name", "vegType", "jainFriendly",
        "spiceLevel", "allergenDataStatus", "sourceAllergensRaw",
        "pricePaise", "prepMinutes", "rating", "updatedAt"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("id") DO UPDATE SET
        "restaurantId" = EXCLUDED."restaurantId",
        "name" = EXCLUDED."name",
        "vegType" = EXCLUDED."vegType",
        "jainFriendly" = EXCLUDED."jainFriendly",
        "spiceLevel" = EXCLUDED."spiceLevel",
        "allergenDataStatus" = EXCLUDED."allergenDataStatus",
        "sourceAllergensRaw" = EXCLUDED."sourceAllergensRaw",
        "pricePaise" = EXCLUDED."pricePaise",
        "prepMinutes" = EXCLUDED."prepMinutes",
        "rating" = EXCLUDED."rating",
        "updatedAt" = CURRENT_TIMESTAMP
    `);
  }
}

async function replaceDishAllergens(
  tx: Prisma.TransactionClient,
  dishes: readonly NormalizedDish[],
): Promise<number> {
  const dishIds = dishes.map((dish) => dish.id);
  await tx.dishAllergen.deleteMany({ where: { dishId: { in: dishIds } } });

  const rows = dishes.flatMap((dish) =>
    dish.allergens.map((allergen) => ({
      dishId: dish.id,
      allergen: ALLERGEN_ENUM[allergen],
    })),
  );

  const CHUNK_SIZE = 1_000;
  for (let offset = 0; offset < rows.length; offset += CHUNK_SIZE) {
    await tx.dishAllergen.createMany({
      data: rows.slice(offset, offset + CHUNK_SIZE),
      skipDuplicates: true,
    });
  }

  return rows.length;
}

async function pruneStaleCatalogue(
  tx: Prisma.TransactionClient,
  dataset: LoadedCatalogueDataset,
): Promise<void> {
  const dishIds = dataset.dishes.map((dish) => dish.id);
  const restaurantIds = dataset.restaurants.map((restaurant) => restaurant.id);
  const cityNames = dataset.cities.map((city) => city.name);

  await tx.dish.deleteMany({ where: { id: { notIn: dishIds } } });
  await tx.restaurant.deleteMany({ where: { id: { notIn: restaurantIds } } });
  await tx.city.deleteMany({ where: { name: { notIn: cityNames } } });
}

async function ensureDefaultDatasetAvailable(): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const archivePath = path.join(repoRoot, 'data/source/twiggy_genie_v1.zip');
  const extractedDir = path.join(repoRoot, 'data/source/twiggy_genie_v1');
  if (fs.existsSync(archivePath) || fs.existsSync(path.join(extractedDir, 'restaurants.json'))) {
    return;
  }
  await fetchDatasetArchive({ archivePath, repoRoot });
}

export async function importCatalogue(
  prisma: PrismaClient,
  options: CatalogueImportOptions = {},
): Promise<CatalogueImportReport> {
  if (options.dataset === undefined && options.datasetOptions === undefined) {
    await ensureDefaultDatasetAvailable();
  }
  const dataset = options.dataset ?? loadCatalogueDataset(options.datasetOptions);
  assertDatasetIntegrity(dataset);

  const startedAt = options.startedAt ?? new Date();
  const warnings = dataset.warnings.map((warning) => ({
    ...warning,
    sourceAllergensRaw: warning.sourceAllergensRaw ?? null,
  }));
  const warningsJson = JSON.parse(JSON.stringify(warnings)) as Prisma.InputJsonValue;

  return prisma.$transaction(
    async (tx) => {
      await upsertCities(tx, dataset.cities);
      await upsertRestaurants(tx, dataset.restaurants);
      await upsertDishes(tx, dataset.dishes);
      const dishAllergenCount = await replaceDishAllergens(tx, dataset.dishes);
      await pruneStaleCatalogue(tx, dataset);

      const completedAt = new Date();
      const audit = await tx.catalogueImport.create({
        data: {
          sourceUrl: dataset.sourceUrl,
          archiveSha256: dataset.archiveSha256,
          sourceChecksumVerified: dataset.sourceChecksumVerified,
          cityCount: dataset.cities.length,
          restaurantCount: dataset.restaurants.length,
          dishCount: dataset.dishes.length,
          knownAllergenCount: dataset.knownAllergenDishCount,
          unknownAllergenCount: dataset.unknownAllergenDishCount,
          warnings: warningsJson,
          startedAt,
          completedAt,
        },
      });

      return {
        importId: audit.id,
        sourceUrl: dataset.sourceUrl,
        archiveSha256: dataset.archiveSha256,
        sourceChecksumVerified: dataset.sourceChecksumVerified,
        cityCount: dataset.cities.length,
        restaurantCount: dataset.restaurants.length,
        dishCount: dataset.dishes.length,
        dishAllergenCount,
        knownAllergenDishCount: dataset.knownAllergenDishCount,
        unknownAllergenDishCount: dataset.unknownAllergenDishCount,
        warnings,
        startedAt,
        completedAt,
      };
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
}
