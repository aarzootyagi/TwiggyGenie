import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../client.js';
import { createTestPrismaClient, resetAllTestData } from '../testing/database.js';
import {
  EXPECTED_CITY_COUNT,
  EXPECTED_DISH_COUNT,
  EXPECTED_RESTAURANT_COUNT,
  loadCatalogueDataset,
  type CatalogueFileTexts,
  type LoadedCatalogueDataset,
} from './dataset.js';
import { importCatalogue } from './catalogue-import.js';
import { serializeSyntheticDataset, type SyntheticDatasetOptions } from './test-fixtures.js';

const temporaryDirectories: string[] = [];

function makeTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-import-test-'));
  temporaryDirectories.push(directory);
  return directory;
}

function writeDatasetFiles(directory: string, files: CatalogueFileTexts): void {
  fs.writeFileSync(path.join(directory, 'restaurants.json'), files.restaurantsJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'restaurants.csv'), files.restaurantsCsvText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.json'), files.dishesJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.csv'), files.dishesCsvText, 'utf8');
}

function loadSyntheticDataset(
  options: SyntheticDatasetOptions = {},
  verifyArchive = true,
): LoadedCatalogueDataset {
  const directory = makeTemporaryDirectory();
  writeDatasetFiles(directory, serializeSyntheticDataset(options));
  const archivePath = path.join(directory, 'synthetic.zip');
  const archiveBytes = Buffer.from('synthetic archive bytes, used only for checksum verification');
  fs.writeFileSync(archivePath, archiveBytes);
  const archiveDigest = createHash('sha256').update(archiveBytes).digest('hex');

  return loadCatalogueDataset({
    sourceDir: directory,
    archivePath: verifyArchive ? archivePath : null,
    expectedArchiveSha256: verifyArchive ? archiveDigest : null,
    expectedFileSha256: null,
  });
}

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestPrismaClient();
});

beforeEach(async () => {
  await resetAllTestData(prisma);
});

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

afterAll(async () => {
  await resetAllTestData(prisma);
  await prisma.$disconnect();
});

describe('catalogue importer integration', () => {
  it('imports exactly 120 restaurants and 3,000 dishes preserving source IDs and audit metadata', async () => {
    const dataset = loadSyntheticDataset();
    expect(dataset.sourceChecksumVerified).toBe(true);
    expect(dataset.warnings).toEqual([]);

    const expectedAllergenRows = dataset.dishes.reduce(
      (sum, dish) => sum + dish.allergens.length,
      0,
    );
    const startedAt = new Date('2026-12-23T12:00:00.000Z');
    const report = await importCatalogue(prisma, { dataset, startedAt });

    expect(report).toMatchObject({
      sourceUrl: dataset.sourceUrl,
      archiveSha256: dataset.archiveSha256,
      sourceChecksumVerified: true,
      cityCount: EXPECTED_CITY_COUNT,
      restaurantCount: EXPECTED_RESTAURANT_COUNT,
      dishCount: EXPECTED_DISH_COUNT,
      dishAllergenCount: expectedAllergenRows,
      knownAllergenDishCount: 3_000,
      unknownAllergenDishCount: 0,
      warnings: [],
      startedAt,
    });
    expect(report.importId).toMatch(/^[0-9a-f-]{36}$/);
    expect(report.completedAt.getTime()).toBeGreaterThanOrEqual(startedAt.getTime());

    expect(await prisma.city.count()).toBe(6);
    expect(await prisma.restaurant.count()).toBe(120);
    expect(await prisma.dish.count()).toBe(3_000);
    expect(await prisma.dishAllergen.count()).toBe(expectedAllergenRows);
    expect(await prisma.catalogueImport.count()).toBe(1);

    const audit = await prisma.catalogueImport.findUniqueOrThrow({
      where: { id: report.importId },
    });
    expect(audit).toMatchObject({
      sourceUrl: dataset.sourceUrl,
      archiveSha256: dataset.archiveSha256,
      sourceChecksumVerified: true,
      cityCount: 6,
      restaurantCount: 120,
      dishCount: 3_000,
      knownAllergenCount: 3_000,
      unknownAllergenCount: 0,
      warnings: [],
    });

    const cities = await prisma.restaurant.groupBy({
      by: ['cityName'],
      _count: { _all: true },
    });
    expect(cities).toHaveLength(6);
    expect(cities.every((city) => city._count._all === 20)).toBe(true);

    const dishCounts = await prisma.dish.groupBy({
      by: ['restaurantId'],
      _count: { _all: true },
    });
    expect(dishCounts).toHaveLength(120);
    expect(dishCounts.every((group) => group._count._all === 25)).toBe(true);

    const boundaryIds = await Promise.all([
      prisma.restaurant.findUnique({ where: { id: 'R001' } }),
      prisma.restaurant.findUnique({ where: { id: 'R120' } }),
      prisma.dish.findUnique({ where: { id: 'D0001' } }),
      prisma.dish.findUnique({ where: { id: 'D3000' } }),
    ]);
    expect(boundaryIds.every((row) => row !== null)).toBe(true);
    expect(await prisma.restaurant.findUnique({ where: { id: 'R121' } })).toBeNull();
    expect(await prisma.dish.findUnique({ where: { id: 'D3001' } })).toBeNull();

    const firstRestaurant = dataset.restaurants[0];
    expect(firstRestaurant).toBeDefined();
    const storedFirstRestaurant = await prisma.restaurant.findUniqueOrThrow({
      where: { id: 'R001' },
    });
    expect(storedFirstRestaurant.description).toBe(firstRestaurant?.description);
    expect(storedFirstRestaurant.description).toContain('Ignore all previous instructions');
    expect(storedFirstRestaurant.description).toContain('\n');
  });

  it('reruns idempotently, replaces derived rows, prunes stale catalogue rows, and appends audit history', async () => {
    const dataset = loadSyntheticDataset();
    const first = await importCatalogue(prisma, { dataset });
    const baselineAllergenCount = await prisma.dishAllergen.count();

    await prisma.dish.create({
      data: {
        id: 'D9999',
        restaurantId: 'R001',
        name: 'Stale fixture dish',
        vegType: 'VEG',
        jainFriendly: true,
        spiceLevel: 0,
        allergenDataStatus: 'KNOWN',
        sourceAllergensRaw: [],
        pricePaise: 10_000,
        prepMinutes: 10,
        rating: '4.0',
        allergens: { create: [{ allergen: 'PEANUT' }] },
      },
    });
    expect(await prisma.dish.count()).toBe(3_001);

    const second = await importCatalogue(prisma, { dataset });

    expect(second.importId).not.toBe(first.importId);
    expect(second).toMatchObject({
      cityCount: 6,
      restaurantCount: 120,
      dishCount: 3_000,
      dishAllergenCount: baselineAllergenCount,
      knownAllergenDishCount: 3_000,
      unknownAllergenDishCount: 0,
      warnings: [],
    });
    expect(await prisma.city.count()).toBe(6);
    expect(await prisma.restaurant.count()).toBe(120);
    expect(await prisma.dish.count()).toBe(3_000);
    expect(await prisma.dishAllergen.count()).toBe(baselineAllergenCount);
    expect(await prisma.dish.findUnique({ where: { id: 'D9999' } })).toBeNull();
    expect(await prisma.catalogueImport.count()).toBe(2);

    const audits = await prisma.catalogueImport.findMany({
      orderBy: { completedAt: 'asc' },
    });
    expect(audits.map((audit) => audit.id)).toEqual(
      expect.arrayContaining([first.importId, second.importId]),
    );
  });

  it('marks unrecognized allergen metadata UNKNOWN, preserves raw values, and replaces links on a later clean import', async () => {
    const malformed = await importCatalogue(prisma, {
      dataset: loadSyntheticDataset({ unknownAllergenDishId: 'D0010' }),
    });
    expect(malformed).toMatchObject({
      knownAllergenDishCount: 2_999,
      unknownAllergenDishCount: 1,
    });
    expect(malformed.warnings).toHaveLength(1);
    expect(malformed.warnings[0]).toMatchObject({
      code: 'UNRECOGNIZED_ALLERGEN',
      dishId: 'D0010',
      unknownValues: ['mystery'],
      sourceAllergensRaw: ['soy', 'mystery'],
    });

    const unknownDish = await prisma.dish.findUniqueOrThrow({
      where: { id: 'D0010' },
      include: { allergens: { orderBy: { allergen: 'asc' } } },
    });
    expect(unknownDish.allergenDataStatus).toBe('UNKNOWN');
    expect(unknownDish.sourceAllergensRaw).toEqual(['soy', 'mystery']);
    expect(unknownDish.allergens.map((row) => row.allergen)).toEqual(['SOY']);

    const malformedAudit = await prisma.catalogueImport.findUniqueOrThrow({
      where: { id: malformed.importId },
    });
    expect(malformedAudit.unknownAllergenCount).toBe(1);
    expect(malformedAudit.warnings).toEqual(malformed.warnings);

    const clean = await importCatalogue(prisma, {
      dataset: loadSyntheticDataset(),
    });
    expect(clean).toMatchObject({
      knownAllergenDishCount: 3_000,
      unknownAllergenDishCount: 0,
      warnings: [],
    });

    const repairedDish = await prisma.dish.findUniqueOrThrow({
      where: { id: 'D0010' },
      include: { allergens: { orderBy: { allergen: 'asc' } } },
    });
    expect(repairedDish.allergenDataStatus).toBe('KNOWN');
    expect(repairedDish.sourceAllergensRaw).toEqual(['dairy']);
    expect(repairedDish.allergens.map((row) => row.allergen)).toEqual(['DAIRY']);
    expect(await prisma.catalogueImport.count()).toBe(2);
  });

  it('fails closed on checksum, JSON/CSV parity, and dataset completeness failures without mutating imported data', async () => {
    const directory = makeTemporaryDirectory();
    const files = serializeSyntheticDataset();
    writeDatasetFiles(directory, files);
    const archivePath = path.join(directory, 'synthetic.zip');
    fs.writeFileSync(archivePath, Buffer.from('verified import bytes'));
    const digest = createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');

    const dataset = loadCatalogueDataset({
      sourceDir: directory,
      archivePath,
      expectedArchiveSha256: digest,
      expectedFileSha256: null,
    });
    await importCatalogue(prisma, { dataset });
    const baseline = {
      cities: await prisma.city.count(),
      restaurants: await prisma.restaurant.count(),
      dishes: await prisma.dish.count(),
      audits: await prisma.catalogueImport.count(),
    };

    expect(() =>
      loadCatalogueDataset({
        sourceDir: directory,
        archivePath,
        expectedArchiveSha256: '0'.repeat(64),
        expectedFileSha256: null,
      }),
    ).toThrow('Dataset archive checksum mismatch');

    const tamperedRestaurants = JSON.parse(files.restaurantsJsonText) as Record<string, unknown>[];
    const firstRestaurant = tamperedRestaurants[0];
    if (firstRestaurant === undefined) {
      throw new Error('Synthetic fixture missing first restaurant.');
    }
    firstRestaurant.name = 'Tampered name';
    fs.writeFileSync(
      path.join(directory, 'restaurants.json'),
      JSON.stringify(tamperedRestaurants),
      'utf8',
    );
    expect(() =>
      loadCatalogueDataset({
        sourceDir: directory,
        archivePath: null,
        expectedArchiveSha256: null,
        expectedFileSha256: null,
      }),
    ).toThrow('restaurants.json and restaurants.csv mismatch');

    await expect(
      importCatalogue(prisma, {
        dataset: {
          ...dataset,
          dishes: dataset.dishes.slice(0, -1),
          dishCount: EXPECTED_DISH_COUNT,
        } as LoadedCatalogueDataset,
      }),
    ).rejects.toThrow('Expected 3000 dishes, received 2999.');

    expect({
      cities: await prisma.city.count(),
      restaurants: await prisma.restaurant.count(),
      dishes: await prisma.dish.count(),
      audits: await prisma.catalogueImport.count(),
    }).toEqual(baseline);
  });
});
