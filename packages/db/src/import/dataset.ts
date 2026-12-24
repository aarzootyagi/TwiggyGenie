import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  CITY_NAMES,
  normalizeAllergenList,
  normalizeVegType,
  type AllergenDataStatus,
  type CanonicalAllergen,
  type DishVegType,
} from '@twiggy/domain';

export const DATASET_SOURCE_URL =
  'https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip';
export const DATASET_ARCHIVE_SHA256 =
  'c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f';

export const EXPECTED_DATASET_FILE_SHA256: Readonly<Record<string, string>> = {
  'README.md': '15ee2593a9cf02bf73914b46c2cd5a4428fb03dbbb85daa2b59443a3c3c320b2',
  'restaurants.json': '4b5456c2fc5d90e8f641a93bf0ed376503597e3eab25f3b7b5b1142235eaed08',
  'restaurants.csv': '49dd90a100c5cab710b88e5e828d7276fa050f7d9f3ebf842f0caca1d6814dd8',
  'dishes.json': 'c83e1dea36bc499cc46e5b01205694a7c3315d16720ab6caea08b3ed15b15c23',
  'dishes.csv': 'ed8fe10bc0f576be5444e81fe093d5c9e68ee53c09640669550bb54640b92f95',
  'intents.json': '9135aee90a94cc974c912253203610d96d07e3c94f9afa4b1b42bd012df0a2bc',
};

export const EXPECTED_RESTAURANT_COUNT = 120;
export const EXPECTED_DISH_COUNT = 3_000;
export const EXPECTED_CITY_COUNT = 6;
export const EXPECTED_DISHES_PER_RESTAURANT = 25;

export const CUISINE_TO_ENUM = {
  Biryani: 'BIRYANI',
  Chinese: 'CHINESE',
  Desserts: 'DESSERTS',
  Healthy: 'HEALTHY',
  'North Indian': 'NORTH_INDIAN',
  Seafood: 'SEAFOOD',
  'South Indian': 'SOUTH_INDIAN',
  'Street Food': 'STREET_FOOD',
} as const;

export type RestaurantCuisineEnum = (typeof CUISINE_TO_ENUM)[keyof typeof CUISINE_TO_ENUM];

export interface NormalizedCity {
  name: string;
  centroidLat: string;
  centroidLng: string;
  timezone: 'Asia/Kolkata';
  restaurantCount: number;
}

export interface NormalizedRestaurant {
  id: string;
  name: string;
  cityName: string;
  cuisine: RestaurantCuisineEnum;
  description: string;
  lat: string;
  lng: string;
  rating: string;
  openHoursRaw: string;
  openMinutes: number;
  closeMinutes: number;
  isOpen: boolean;
  priceBand: number;
}

export interface NormalizedDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergenDataStatus: AllergenDataStatus;
  sourceAllergensPresent: boolean;
  sourceAllergensRaw: unknown;
  allergens: CanonicalAllergen[];
  pricePaise: number;
  prepMinutes: number;
  rating: string;
}

export interface ImportWarning {
  code:
    | 'MISSING_ALLERGEN_METADATA'
    | 'ALLERGENS_NOT_ARRAY'
    | 'ALLERGEN_NOT_STRING'
    | 'UNRECOGNIZED_ALLERGEN';
  dishId: string;
  unknownValues: string[];
  sourceAllergensRaw: unknown;
}

export interface NormalizedCatalogueData {
  cities: NormalizedCity[];
  restaurants: NormalizedRestaurant[];
  dishes: NormalizedDish[];
  warnings: ImportWarning[];
  knownAllergenDishCount: number;
  unknownAllergenDishCount: number;
}

export interface LoadedCatalogueDataset extends NormalizedCatalogueData {
  sourceUrl: string;
  archiveSha256: string;
  sourceChecksumVerified: boolean;
  sourceDirectory: string;
}

export interface DatasetLoadOptions {
  sourceDir?: string;
  archivePath?: string | null;
  expectedArchiveSha256?: string | null;
  expectedFileSha256?: Readonly<Record<string, string>> | null;
  declaredArchiveSha256?: string;
  sourceUrl?: string;
  repoRoot?: string;
}

export interface CatalogueFileTexts {
  restaurantsJsonText: string;
  restaurantsCsvText: string;
  dishesJsonText: string;
  dishesCsvText: string;
}

const RESTAURANT_CSV_HEADER = [
  'id',
  'name',
  'city',
  'cuisine',
  'description',
  'lat',
  'lng',
  'rating',
  'open_hours',
  'is_open',
  'price_band',
] as const;

const DISH_CSV_HEADER = [
  'id',
  'restaurant_id',
  'name',
  'veg_type',
  'jain_friendly',
  'spice_level',
  'allergens',
  'price',
  'prep_minutes',
  'rating',
] as const;

const RESTAURANT_FIELDS = new Set<string>(RESTAURANT_CSV_HEADER);
const DISH_FIELDS = new Set<string>(DISH_CSV_HEADER);

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function parseJsonArray(text: string, fileLabel: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${fileLabel} is not valid JSON: ${(error as Error).message}`, {
      cause: error,
    });
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${fileLabel} must contain a JSON array.`);
  }
  return parsed;
}

export function parseCsv(text: string): string[][] {
  const input = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];

    if (inQuotes) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') {
        index += 1;
      }
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') {
        rows.push(row);
      }
      row = [];
    } else {
      field += char;
    }
  }

  if (inQuotes) {
    throw new Error('CSV contains an unterminated quoted field.');
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function parseCsvRecords(text: string, expectedHeader: readonly string[], fileLabel: string) {
  const rows = parseCsv(text);
  if (rows.length === 0) {
    throw new Error(`${fileLabel} is empty.`);
  }

  const header = rows[0];
  if (header === undefined || !isDeepStrictEqual(header, [...expectedHeader])) {
    throw new Error(`${fileLabel} header does not match the expected dataset schema.`);
  }

  const records: Array<Record<string, string>> = [];
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined || row.length !== expectedHeader.length) {
      throw new Error(`${fileLabel} row ${index + 1} has an unexpected column count.`);
    }
    const record: Record<string, string> = {};
    expectedHeader.forEach((column, columnIndex) => {
      const value = row[columnIndex];
      if (value === undefined) {
        throw new Error(`${fileLabel} row ${index + 1} is missing column ${column}.`);
      }
      record[column] = value;
    });
    records.push(record);
  }
  return records;
}

function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 'True' || value === 'true') {
    return true;
  }
  if (value === 'False' || value === 'false') {
    return false;
  }
  throw new Error(`${field} must be a boolean.`);
}

function parseFiniteNumber(value: unknown, field: string): number {
  const numberValue = typeof value === 'number' ? value : Number(value);
  if (
    (typeof value === 'string' && value.trim() === '') ||
    typeof value === 'boolean' ||
    value === null ||
    !Number.isFinite(numberValue)
  ) {
    throw new Error(`${field} must be a finite number.`);
  }
  return numberValue;
}

function parseInteger(value: unknown, field: string): number {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new Error(`${field} must be an integer.`);
    }
    return value;
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number(value);
  }
  throw new Error(`${field} must be an integer.`);
}

function assertPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function parseOpenHours(
  openHours: unknown,
  restaurantId: string,
): {
  openMinutes: number;
  closeMinutes: number;
} {
  if (typeof openHours !== 'string') {
    throw new Error(`${restaurantId}: open_hours must be a string.`);
  }
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(openHours);
  if (match === null) {
    throw new Error(`${restaurantId}: open_hours must match HH:MM-HH:MM.`);
  }
  const [openHour, openMinute, closeHour, closeMinute] = match.slice(1);
  if (
    openHour === undefined ||
    openMinute === undefined ||
    closeHour === undefined ||
    closeMinute === undefined
  ) {
    throw new Error(`${restaurantId}: open_hours could not be parsed.`);
  }
  return {
    openMinutes: Number(openHour) * 60 + Number(openMinute),
    closeMinutes: Number(closeHour) * 60 + Number(closeMinute),
  };
}

function assertOneDecimal(value: number, field: string): void {
  if (Math.abs(value * 10 - Math.round(value * 10)) > 1e-9) {
    throw new Error(`${field} must have at most one decimal place.`);
  }
}

export function normalizeRestaurantRecord(raw: unknown): NormalizedRestaurant {
  const record = assertPlainRecord(raw, 'restaurant');
  for (const key of Object.keys(record)) {
    if (!RESTAURANT_FIELDS.has(key)) {
      throw new Error(`Restaurant has unknown field ${key}.`);
    }
  }

  const id = record.id;
  const name = record.name;
  const city = record.city;
  const cuisine = record.cuisine;
  const description = record.description;
  const openHours = record.open_hours;

  if (typeof id !== 'string' || !/^R\d{3}$/.test(id)) {
    throw new Error('Restaurant id must match R###.');
  }
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error(`${id}: name must be a non-empty string.`);
  }
  if (typeof city !== 'string' || !(CITY_NAMES as readonly string[]).includes(city)) {
    throw new Error(`${id}: unsupported city.`);
  }
  if (typeof cuisine !== 'string' || !(cuisine in CUISINE_TO_ENUM)) {
    throw new Error(`${id}: unsupported cuisine.`);
  }
  if (typeof description !== 'string') {
    throw new Error(`${id}: description must be a string.`);
  }

  const lat = parseFiniteNumber(record.lat, `${id}.lat`);
  const lng = parseFiniteNumber(record.lng, `${id}.lng`);
  const rating = parseFiniteNumber(record.rating, `${id}.rating`);
  const priceBand = parseInteger(record.price_band, `${id}.price_band`);
  const isOpen = parseBoolean(record.is_open, `${id}.is_open`);
  const { openMinutes, closeMinutes } = parseOpenHours(openHours, id);

  if (lat < -90 || lat > 90) {
    throw new Error(`${id}: lat is out of range.`);
  }
  if (lng < -180 || lng > 180) {
    throw new Error(`${id}: lng is out of range.`);
  }
  if (rating < 0 || rating > 5) {
    throw new Error(`${id}: rating is out of range.`);
  }
  assertOneDecimal(rating, `${id}.rating`);
  if (priceBand < 1 || priceBand > 4) {
    throw new Error(`${id}: price_band must be between 1 and 4.`);
  }

  return {
    id,
    name,
    cityName: city,
    cuisine: CUISINE_TO_ENUM[cuisine as keyof typeof CUISINE_TO_ENUM],
    description,
    lat: lat.toFixed(6),
    lng: lng.toFixed(6),
    rating: rating.toFixed(1),
    openHoursRaw: openHours as string,
    openMinutes,
    closeMinutes,
    isOpen,
    priceBand,
  };
}

export function normalizeDishRecord(
  raw: unknown,
  restaurantIds?: ReadonlySet<string>,
): { dish: NormalizedDish; warning: ImportWarning | null } {
  const record = assertPlainRecord(raw, 'dish');
  for (const key of Object.keys(record)) {
    if (!DISH_FIELDS.has(key)) {
      throw new Error(`Dish has unknown field ${key}.`);
    }
  }

  const id = record.id;
  const restaurantId = record.restaurant_id;
  const name = record.name;
  const vegTypeRaw = record.veg_type;
  const jainFriendlyRaw = record.jain_friendly;
  const spiceLevelRaw = record.spice_level;
  const priceRaw = record.price;
  const prepMinutesRaw = record.prep_minutes;
  const ratingRaw = record.rating;

  if (typeof id !== 'string' || !/^D\d{4}$/.test(id)) {
    throw new Error('Dish id must match D####.');
  }
  if (typeof restaurantId !== 'string' || !/^R\d{3}$/.test(restaurantId)) {
    throw new Error(`${id}: restaurant_id must match R###.`);
  }
  if (restaurantIds !== undefined && !restaurantIds.has(restaurantId)) {
    throw new Error(`${id}: references unknown restaurant ${restaurantId}.`);
  }
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error(`${id}: name must be a non-empty string.`);
  }
  if (typeof vegTypeRaw !== 'string') {
    throw new Error(`${id}: veg_type must be a string.`);
  }
  let vegType: DishVegType;
  try {
    vegType = normalizeVegType(vegTypeRaw);
  } catch {
    throw new Error(`${id}: unsupported veg_type.`);
  }

  const jainFriendly = parseBoolean(jainFriendlyRaw, `${id}.jain_friendly`);
  const spiceLevel = parseInteger(spiceLevelRaw, `${id}.spice_level`);
  const price = parseInteger(priceRaw, `${id}.price`);
  const prepMinutes = parseInteger(prepMinutesRaw, `${id}.prep_minutes`);
  const rating = parseFiniteNumber(ratingRaw, `${id}.rating`);

  if (spiceLevel < 0 || spiceLevel > 5) {
    throw new Error(`${id}: spice_level must be between 0 and 5.`);
  }
  if (price < 1) {
    throw new Error(`${id}: price must be positive.`);
  }
  if (prepMinutes < 1) {
    throw new Error(`${id}: prep_minutes must be positive.`);
  }
  if (rating < 0 || rating > 5) {
    throw new Error(`${id}: rating is out of range.`);
  }
  assertOneDecimal(rating, `${id}.rating`);

  const sourceAllergensPresent = Object.prototype.hasOwnProperty.call(record, 'allergens');
  const sourceAllergensRaw = sourceAllergensPresent ? record.allergens : undefined;
  const normalization = normalizeAllergenList(sourceAllergensRaw);

  const warning: ImportWarning | null =
    normalization.issue === null
      ? null
      : {
          code:
            normalization.issue === 'missing_allergens'
              ? 'MISSING_ALLERGEN_METADATA'
              : normalization.issue === 'allergens_not_array'
                ? 'ALLERGENS_NOT_ARRAY'
                : normalization.issue === 'allergen_not_string'
                  ? 'ALLERGEN_NOT_STRING'
                  : 'UNRECOGNIZED_ALLERGEN',
          dishId: id,
          unknownValues: normalization.unknownValues,
          sourceAllergensRaw,
        };

  return {
    dish: {
      id,
      restaurantId,
      name,
      vegType,
      jainFriendly,
      spiceLevel,
      allergenDataStatus: normalization.status,
      sourceAllergensPresent,
      sourceAllergensRaw,
      allergens: normalization.canonical,
      pricePaise: price * 100,
      prepMinutes,
      rating: rating.toFixed(1),
    },
    warning,
  };
}

function normalizeRestaurantCsvRecord(row: Record<string, string>): unknown {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: parseFiniteNumber(row.lat, 'restaurants.csv lat'),
    lng: parseFiniteNumber(row.lng, 'restaurants.csv lng'),
    rating: parseFiniteNumber(row.rating, 'restaurants.csv rating'),
    open_hours: row.open_hours,
    is_open: parseBoolean(row.is_open, 'restaurants.csv is_open'),
    price_band: parseInteger(row.price_band, 'restaurants.csv price_band'),
  };
}

function normalizeDishCsvRecord(row: Record<string, string>): unknown {
  const allergenCell = row.allergens ?? '';
  const allergens = allergenCell === '' ? [] : allergenCell.split(';').map((value) => value.trim());
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: parseBoolean(row.jain_friendly, 'dishes.csv jain_friendly'),
    spice_level: parseInteger(row.spice_level, 'dishes.csv spice_level'),
    allergens,
    price: parseInteger(row.price, 'dishes.csv price'),
    prep_minutes: parseInteger(row.prep_minutes, 'dishes.csv prep_minutes'),
    rating: parseFiniteNumber(row.rating, 'dishes.csv rating'),
  };
}

function computeCities(restaurants: readonly NormalizedRestaurant[]): NormalizedCity[] {
  const grouped = new Map<string, { lat: number; lng: number; count: number }>();

  for (const restaurant of restaurants) {
    const entry = grouped.get(restaurant.cityName) ?? { lat: 0, lng: 0, count: 0 };
    entry.lat += Number(restaurant.lat);
    entry.lng += Number(restaurant.lng);
    entry.count += 1;
    grouped.set(restaurant.cityName, entry);
  }

  const cities: NormalizedCity[] = [];
  for (const cityName of CITY_NAMES) {
    const entry = grouped.get(cityName);
    if (entry === undefined || entry.count === 0) {
      throw new Error(`Dataset is missing restaurants for city ${cityName}.`);
    }
    cities.push({
      name: cityName,
      centroidLat: (entry.lat / entry.count).toFixed(6),
      centroidLng: (entry.lng / entry.count).toFixed(6),
      timezone: 'Asia/Kolkata',
      restaurantCount: entry.count,
    });
  }

  const unexpectedCities = [...grouped.keys()].filter(
    (city) => !(CITY_NAMES as readonly string[]).includes(city),
  );
  if (unexpectedCities.length > 0) {
    throw new Error(`Dataset contains unsupported cities: ${unexpectedCities.join(', ')}`);
  }
  if (cities.length !== EXPECTED_CITY_COUNT) {
    throw new Error(`Expected ${EXPECTED_CITY_COUNT} cities, received ${cities.length}.`);
  }

  return cities;
}

function assertExpectedIdSet(
  ids: readonly string[],
  prefix: 'R' | 'D',
  digits: number,
  count: number,
): void {
  if (ids.length !== count) {
    throw new Error(`Expected ${count} ${prefix} records, received ${ids.length}.`);
  }
  const expectedIds = Array.from(
    { length: count },
    (_, index) => `${prefix}${String(index + 1).padStart(digits, '0')}`,
  );
  const actualIds = new Set(ids);
  if (actualIds.size !== ids.length) {
    throw new Error(`Duplicate ${prefix} IDs found in source data.`);
  }
  for (const expectedId of expectedIds) {
    if (!actualIds.has(expectedId)) {
      throw new Error(`Source data is missing expected ID ${expectedId}.`);
    }
  }
}

export function parseCatalogueFiles(files: CatalogueFileTexts): NormalizedCatalogueData {
  const restaurantJsonRaw = parseJsonArray(files.restaurantsJsonText, 'restaurants.json');
  const dishJsonRaw = parseJsonArray(files.dishesJsonText, 'dishes.json');
  const restaurantCsvRaw = parseCsvRecords(
    files.restaurantsCsvText,
    RESTAURANT_CSV_HEADER,
    'restaurants.csv',
  );
  const dishCsvRaw = parseCsvRecords(files.dishesCsvText, DISH_CSV_HEADER, 'dishes.csv');

  if (restaurantJsonRaw.length !== EXPECTED_RESTAURANT_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_RESTAURANT_COUNT} restaurants in JSON, received ${restaurantJsonRaw.length}.`,
    );
  }
  if (dishJsonRaw.length !== EXPECTED_DISH_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_DISH_COUNT} dishes in JSON, received ${dishJsonRaw.length}.`,
    );
  }
  if (restaurantCsvRaw.length !== restaurantJsonRaw.length) {
    throw new Error('restaurants.csv and restaurants.json row counts differ.');
  }
  if (dishCsvRaw.length !== dishJsonRaw.length) {
    throw new Error('dishes.csv and dishes.json row counts differ.');
  }

  const restaurants: NormalizedRestaurant[] = [];
  for (let index = 0; index < restaurantJsonRaw.length; index += 1) {
    const jsonRecord = restaurantJsonRaw[index];
    const csvRecord = restaurantCsvRaw[index];
    if (csvRecord === undefined) {
      throw new Error(`Missing restaurants.csv row ${index + 1}.`);
    }
    const fromCsv = normalizeRestaurantCsvRecord(csvRecord);
    if (!isDeepStrictEqual(jsonRecord, fromCsv)) {
      throw new Error(`restaurants.json and restaurants.csv mismatch at row ${index + 1}.`);
    }
    restaurants.push(normalizeRestaurantRecord(jsonRecord));
  }

  assertExpectedIdSet(
    restaurants.map((restaurant) => restaurant.id),
    'R',
    3,
    EXPECTED_RESTAURANT_COUNT,
  );

  const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));
  const dishesPerRestaurant = new Map<string, number>();
  const dishes: NormalizedDish[] = [];
  const warnings: ImportWarning[] = [];

  for (let index = 0; index < dishJsonRaw.length; index += 1) {
    const jsonRecord = dishJsonRaw[index];
    const csvRecord = dishCsvRaw[index];
    if (csvRecord === undefined) {
      throw new Error(`Missing dishes.csv row ${index + 1}.`);
    }
    const fromCsv = normalizeDishCsvRecord(csvRecord);
    if (!isDeepStrictEqual(jsonRecord, fromCsv)) {
      throw new Error(`dishes.json and dishes.csv mismatch at row ${index + 1}.`);
    }

    const { dish, warning } = normalizeDishRecord(jsonRecord, restaurantIds);
    dishes.push(dish);
    if (warning !== null) {
      warnings.push(warning);
    }
    dishesPerRestaurant.set(
      dish.restaurantId,
      (dishesPerRestaurant.get(dish.restaurantId) ?? 0) + 1,
    );
  }

  assertExpectedIdSet(
    dishes.map((dish) => dish.id),
    'D',
    4,
    EXPECTED_DISH_COUNT,
  );

  for (const restaurantId of restaurantIds) {
    const count = dishesPerRestaurant.get(restaurantId) ?? 0;
    if (count !== EXPECTED_DISHES_PER_RESTAURANT) {
      throw new Error(
        `Expected ${EXPECTED_DISHES_PER_RESTAURANT} dishes for ${restaurantId}, received ${count}.`,
      );
    }
  }

  const cities = computeCities(restaurants);
  if (cities.length !== EXPECTED_CITY_COUNT) {
    throw new Error(`Expected ${EXPECTED_CITY_COUNT} cities, received ${cities.length}.`);
  }
  for (const city of cities) {
    if (city.restaurantCount !== 20) {
      throw new Error(`Expected 20 restaurants in ${city.name}, received ${city.restaurantCount}.`);
    }
  }

  const knownAllergenDishCount = dishes.filter(
    (dish) => dish.allergenDataStatus === 'KNOWN',
  ).length;
  const unknownAllergenDishCount = dishes.length - knownAllergenDishCount;

  return {
    cities,
    restaurants,
    dishes,
    warnings,
    knownAllergenDishCount,
    unknownAllergenDishCount,
  };
}

function findDatasetDirectory(root: string): string | null {
  if (fs.existsSync(path.join(root, 'restaurants.json'))) {
    return root;
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const candidate = findDatasetDirectory(path.join(root, entry.name));
      if (candidate !== null) {
        return candidate;
      }
    }
  }
  return null;
}

function readDatasetFiles(sourceDir: string): CatalogueFileTexts {
  const read = (name: string): string => fs.readFileSync(path.join(sourceDir, name), 'utf8');
  return {
    restaurantsJsonText: read('restaurants.json'),
    restaurantsCsvText: read('restaurants.csv'),
    dishesJsonText: read('dishes.json'),
    dishesCsvText: read('dishes.csv'),
  };
}

export interface FetchDatasetArchiveOptions {
  url?: string;
  archivePath?: string;
  expectedSha256?: string;
  repoRoot?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Downloads the dataset archive to a temporary file, verifies its SHA-256, and
 * only then moves it into place. A checksum mismatch leaves no archive behind.
 */
export async function fetchDatasetArchive(
  options: FetchDatasetArchiveOptions = {},
): Promise<{ archivePath: string; archiveSha256: string }> {
  const repoRoot =
    options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const url = options.url ?? DATASET_SOURCE_URL;
  const archivePath = options.archivePath ?? path.join(repoRoot, 'data/source/twiggy_genie_v1.zip');
  const expectedSha256 = options.expectedSha256 ?? DATASET_ARCHIVE_SHA256;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (typeof fetchImpl !== 'function') {
    throw new Error('No fetch implementation is available to download the dataset archive.');
  }

  let response: Response;
  try {
    response = await fetchImpl(url);
  } catch (error) {
    throw new Error(`Failed to download dataset archive from ${url}.`, { cause: error });
  }
  if (!response.ok) {
    throw new Error(`Failed to download dataset archive from ${url}: HTTP ${response.status}.`);
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  const actualSha256 = createHash('sha256').update(bytes).digest('hex');
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `Dataset archive checksum mismatch: expected ${expectedSha256}, received ${actualSha256}.`,
    );
  }

  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  const temporaryPath = `${archivePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, bytes);
    fs.renameSync(temporaryPath, archivePath);
  } catch (error) {
    if (fs.existsSync(temporaryPath)) {
      fs.rmSync(temporaryPath, { force: true });
    }
    throw new Error(`Failed to store downloaded dataset archive at ${archivePath}.`, {
      cause: error,
    });
  }

  return { archivePath, archiveSha256: actualSha256 };
}

export function loadCatalogueDataset(options: DatasetLoadOptions = {}): LoadedCatalogueDataset {
  const repoRoot =
    options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const usingDefaults =
    options.sourceDir === undefined &&
    options.archivePath === undefined &&
    options.expectedArchiveSha256 === undefined &&
    options.expectedFileSha256 === undefined;

  let sourceDir = options.sourceDir ?? path.join(repoRoot, 'data/source/twiggy_genie_v1');
  const archivePath =
    options.archivePath === undefined
      ? usingDefaults
        ? path.join(repoRoot, 'data/source/twiggy_genie_v1.zip')
        : null
      : options.archivePath;
  const expectedArchiveSha256 =
    options.expectedArchiveSha256 === undefined
      ? usingDefaults
        ? DATASET_ARCHIVE_SHA256
        : null
      : options.expectedArchiveSha256;
  const expectedFileSha256 =
    options.expectedFileSha256 === undefined
      ? usingDefaults
        ? EXPECTED_DATASET_FILE_SHA256
        : null
      : options.expectedFileSha256;

  let archiveSha256 = options.declaredArchiveSha256 ?? '0'.repeat(64);
  let sourceChecksumVerified = false;
  let tempDir: string | null = null;

  try {
    if (expectedArchiveSha256 !== null && (archivePath === null || !fs.existsSync(archivePath))) {
      throw new Error('Dataset archive is missing; cannot verify source checksum.');
    }

    if (archivePath !== null && fs.existsSync(archivePath)) {
      const actualArchiveSha256 = sha256File(archivePath);
      if (expectedArchiveSha256 !== null && actualArchiveSha256 !== expectedArchiveSha256) {
        throw new Error(
          `Dataset archive checksum mismatch: expected ${expectedArchiveSha256}, received ${actualArchiveSha256}.`,
        );
      }
      archiveSha256 = actualArchiveSha256;
      sourceChecksumVerified = expectedArchiveSha256 !== null;
    }

    if (!fs.existsSync(path.join(sourceDir, 'restaurants.json'))) {
      if (archivePath === null || !fs.existsSync(archivePath)) {
        throw new Error(`Dataset directory ${sourceDir} is missing restaurants.json.`);
      }
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-genie-dataset-'));
      const extraction = spawnSync('unzip', ['-q', archivePath, '-d', tempDir], {
        encoding: 'utf8',
      });
      if (extraction.status !== 0) {
        throw new Error(
          `Failed to extract verified dataset archive: ${extraction.stderr || extraction.error?.message || 'unzip failed'}`,
        );
      }
      const extractedDir = findDatasetDirectory(tempDir);
      if (extractedDir === null) {
        throw new Error('Verified dataset archive does not contain restaurants.json.');
      }
      sourceDir = extractedDir;
    }

    if (expectedFileSha256 !== null) {
      for (const [fileName, expectedHash] of Object.entries(expectedFileSha256)) {
        const filePath = path.join(sourceDir, fileName);
        if (!fs.existsSync(filePath)) {
          throw new Error(`Verified dataset is missing ${fileName}.`);
        }
        const actualHash = sha256File(filePath);
        if (actualHash !== expectedHash) {
          throw new Error(`Dataset file checksum mismatch for ${fileName}.`);
        }
      }
    }

    const files = readDatasetFiles(sourceDir);
    if (archivePath === null || !fs.existsSync(archivePath)) {
      archiveSha256 = sha256Text(
        `${files.restaurantsJsonText}\n${files.restaurantsCsvText}\n${files.dishesJsonText}\n${files.dishesCsvText}`,
      );
    }

    const data = parseCatalogueFiles(files);
    return {
      ...data,
      sourceUrl: options.sourceUrl ?? DATASET_SOURCE_URL,
      archiveSha256,
      sourceChecksumVerified,
      sourceDirectory: sourceDir,
    };
  } finally {
    if (tempDir !== null) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}
