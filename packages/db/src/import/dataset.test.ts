import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  normalizeDishRecord,
  normalizeRestaurantRecord,
  parseCatalogueFiles,
  parseCsv,
  fetchDatasetArchive,
  loadCatalogueDataset,
  type CatalogueFileTexts,
} from './dataset.js';
import {
  buildSyntheticDishRecords,
  buildSyntheticRestaurantRecords,
  serializeSyntheticDataset,
} from './test-fixtures.js';

const temporaryDirectories: string[] = [];

function makeTempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-dataset-test-'));
  temporaryDirectories.push(directory);
  return directory;
}

function writeDatasetFiles(directory: string, files: CatalogueFileTexts): void {
  fs.writeFileSync(path.join(directory, 'restaurants.json'), files.restaurantsJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'restaurants.csv'), files.restaurantsCsvText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.json'), files.dishesJsonText, 'utf8');
  fs.writeFileSync(path.join(directory, 'dishes.csv'), files.dishesCsvText, 'utf8');
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

describe('CSV parsing', () => {
  it('parses BOMs, quoted commas, escaped quotes, embedded newlines, and CRLF', () => {
    const rows = parseCsv(
      '\uFEFFid,name,note\r\nR001,"Cafe, One","She said ""hi""\nnext line"\r\nR002,Plain,',
    );
    expect(rows).toEqual([
      ['id', 'name', 'note'],
      ['R001', 'Cafe, One', 'She said "hi"\nnext line'],
      ['R002', 'Plain', ''],
    ]);
  });

  it('skips blank lines and rejects unterminated quotes', () => {
    expect(parseCsv('a,b\n\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(() => parseCsv('a\n"unterminated')).toThrow('unterminated');
  });
});

describe('record normalization and validation', () => {
  it('normalizes valid restaurant records and preserves raw hours', () => {
    const raw = {
      id: 'R001',
      name: 'Cafe One',
      city: 'Bengaluru',
      cuisine: 'North Indian',
      description: 'Untrusted, but preserved text.',
      lat: 12.9716,
      lng: 77.5946,
      rating: 4.5,
      open_hours: '18:00-02:00',
      is_open: true,
      price_band: 2,
    };
    expect(normalizeRestaurantRecord(raw)).toEqual({
      id: 'R001',
      name: 'Cafe One',
      cityName: 'Bengaluru',
      cuisine: 'NORTH_INDIAN',
      description: 'Untrusted, but preserved text.',
      lat: '12.971600',
      lng: '77.594600',
      rating: '4.5',
      openHoursRaw: '18:00-02:00',
      openMinutes: 1080,
      closeMinutes: 120,
      isOpen: true,
      priceBand: 2,
    });
  });

  it('rejects malformed restaurant inputs', () => {
    const valid = buildSyntheticRestaurantRecords()[0];
    if (valid === undefined) throw new Error('Fixture missing');
    const cases: Array<Record<string, unknown>> = [
      { ...valid, id: 'R1' },
      { ...valid, city: 'Atlantis' },
      { ...valid, cuisine: 'Martian' },
      { ...valid, open_hours: '25:00-26:00' },
      { ...valid, open_hours: '10:00' },
      { ...valid, lat: 91 },
      { ...valid, lng: 181 },
      { ...valid, rating: 5.1 },
      { ...valid, rating: 4.55 },
      { ...valid, price_band: 5 },
      { ...valid, is_open: 'maybe' },
      { ...valid, unexpected: true },
      { ...valid, name: '' },
      { ...valid, description: 123 },
    ];
    for (const raw of cases) {
      expect(() => normalizeRestaurantRecord(raw)).toThrow();
    }
  });

  it('normalizes valid dishes and preserves raw allergen metadata', () => {
    const base = buildSyntheticDishRecords()[0];
    if (base === undefined) throw new Error('Fixture missing');
    const result = normalizeDishRecord(
      {
        ...base,
        id: 'D0001',
        restaurant_id: 'R001',
        allergens: ['groundnuts', 'milk products', 'wheat', 'nuts'],
        price: '125',
        rating: '4.5',
        veg_type: 'veg',
      },
      new Set(['R001']),
    );
    expect(result.warning).toBeNull();
    expect(result.dish).toEqual({
      id: 'D0001',
      restaurantId: 'R001',
      name: 'Synthetic Dish 1',
      vegType: 'VEG',
      jainFriendly: true,
      spiceLevel: 0,
      allergenDataStatus: 'KNOWN',
      sourceAllergensPresent: true,
      sourceAllergensRaw: ['groundnuts', 'milk products', 'wheat', 'nuts'],
      allergens: ['dairy', 'gluten', 'peanut', 'tree_nut'],
      pricePaise: 12500,
      prepMinutes: 10,
      rating: '4.5',
    });
  });

  it('marks missing, non-array, and unrecognized allergen metadata UNKNOWN with warnings', () => {
    const base = buildSyntheticDishRecords()[4];
    if (base === undefined) throw new Error('Fixture missing');
    const withoutAllergens = { ...base };
    delete withoutAllergens.allergens;

    const missing = normalizeDishRecord(withoutAllergens);
    expect(missing.dish.allergenDataStatus).toBe('UNKNOWN');
    expect(missing.dish.allergens).toEqual([]);
    expect(missing.dish.sourceAllergensPresent).toBe(false);
    expect(missing.warning).toMatchObject({
      code: 'MISSING_ALLERGEN_METADATA',
      dishId: base.id,
      unknownValues: [],
    });

    const nullValue = normalizeDishRecord({ ...base, allergens: null });
    expect(nullValue.dish.allergenDataStatus).toBe('UNKNOWN');
    expect(nullValue.dish.sourceAllergensPresent).toBe(true);
    expect(nullValue.dish.sourceAllergensRaw).toBeNull();
    expect(nullValue.warning?.code).toBe('MISSING_ALLERGEN_METADATA');

    const nonArray = normalizeDishRecord({ ...base, allergens: 'peanut' });
    expect(nonArray.dish.allergenDataStatus).toBe('UNKNOWN');
    expect(nonArray.dish.allergens).toEqual([]);
    expect(nonArray.warning?.code).toBe('ALLERGENS_NOT_ARRAY');

    const unrecognized = normalizeDishRecord({
      ...base,
      allergens: ['soy', 'mystery', 42],
    });
    expect(unrecognized.dish.allergenDataStatus).toBe('UNKNOWN');
    expect(unrecognized.dish.allergens).toEqual(['soy']);
    expect(unrecognized.dish.sourceAllergensRaw).toEqual(['soy', 'mystery', 42]);
    expect(unrecognized.warning).toMatchObject({
      code: 'UNRECOGNIZED_ALLERGEN',
      unknownValues: ['mystery'],
    });

    const nonString = normalizeDishRecord({ ...base, allergens: ['soy', 42] });
    expect(nonString.dish.allergenDataStatus).toBe('UNKNOWN');
    expect(nonString.dish.allergens).toEqual(['soy']);
    expect(nonString.warning?.code).toBe('ALLERGEN_NOT_STRING');
  });

  it('rejects malformed dish records and unknown restaurant references', () => {
    const base = buildSyntheticDishRecords()[0];
    if (base === undefined) throw new Error('Fixture missing');
    const cases: Array<{ raw: Record<string, unknown>; restaurantIds?: Set<string> }> = [
      { raw: { ...base, id: 'D1' } },
      { raw: { ...base, restaurant_id: 'R1' } },
      { raw: { ...base, restaurant_id: 'R999' }, restaurantIds: new Set(['R001']) },
      { raw: { ...base, name: '' } },
      { raw: { ...base, veg_type: 'vegan' } },
      { raw: { ...base, jain_friendly: 'maybe' } },
      { raw: { ...base, spice_level: 6 } },
      { raw: { ...base, price: 0 } },
      { raw: { ...base, prep_minutes: 0 } },
      { raw: { ...base, rating: 5.2 } },
      { raw: { ...base, rating: 4.55 } },
      { raw: { ...base, unexpected: true } },
    ];
    for (const testCase of cases) {
      expect(() => normalizeDishRecord(testCase.raw, testCase.restaurantIds)).toThrow();
    }
  });
});

describe('catalogue file parsing and parity', () => {
  it('validates exact counts, IDs, city centroids, and zero warnings for valid files', () => {
    const files = serializeSyntheticDataset();
    const parsed = parseCatalogueFiles(files);
    expect(parsed.cities).toHaveLength(6);
    expect(parsed.restaurants).toHaveLength(120);
    expect(parsed.dishes).toHaveLength(3_000);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.knownAllergenDishCount).toBe(3_000);
    expect(parsed.unknownAllergenDishCount).toBe(0);
    expect(parsed.restaurants[0]?.id).toBe('R001');
    expect(parsed.dishes[0]?.id).toBe('D0001');
    expect(parsed.dishes[2_999]?.id).toBe('D3000');
    expect(parsed.cities.every((city) => city.restaurantCount === 20)).toBe(true);
    expect(parsed.cities[0]).toMatchObject({
      name: 'Bengaluru',
      timezone: 'Asia/Kolkata',
      restaurantCount: 20,
    });
    expect(parsed.cities[0]?.centroidLat).toMatch(/^\d+\.\d{6}$/);
    const counts = new Map<string, number>();
    for (const dish of parsed.dishes) {
      counts.set(dish.restaurantId, (counts.get(dish.restaurantId) ?? 0) + 1);
    }
    expect(counts.size).toBe(120);
    expect([...counts.values()].every((count) => count === 25)).toBe(true);
  });

  it('reports warnings while preserving canonical known allergens on UNKNOWN dishes', () => {
    const files = serializeSyntheticDataset({ unknownAllergenDishId: 'D0010' });
    const parsed = parseCatalogueFiles(files);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toMatchObject({
      code: 'UNRECOGNIZED_ALLERGEN',
      dishId: 'D0010',
      unknownValues: ['mystery'],
    });
    expect(parsed.knownAllergenDishCount).toBe(2_999);
    expect(parsed.unknownAllergenDishCount).toBe(1);
    const unknownDish = parsed.dishes.find((dish) => dish.id === 'D0010');
    expect(unknownDish?.allergenDataStatus).toBe('UNKNOWN');
    expect(unknownDish?.allergens).toEqual(['soy']);
    expect(unknownDish?.sourceAllergensRaw).toEqual(['soy', 'mystery']);
  });

  it('fails closed on JSON/CSV mismatches, header corruption, and count changes', () => {
    const files = serializeSyntheticDataset();

    const mismatchedJson = JSON.parse(files.restaurantsJsonText) as Record<string, unknown>[];
    if (mismatchedJson[0] !== undefined) mismatchedJson[0].name = 'Tampered Name';
    expect(() =>
      parseCatalogueFiles({
        ...files,
        restaurantsJsonText: JSON.stringify(mismatchedJson),
      }),
    ).toThrow('restaurants.json and restaurants.csv mismatch');

    const fewerDishes = (JSON.parse(files.dishesJsonText) as Record<string, unknown>[]).slice(
      0,
      -1,
    );
    expect(() =>
      parseCatalogueFiles({ ...files, dishesJsonText: JSON.stringify(fewerDishes) }),
    ).toThrow();

    expect(() =>
      parseCatalogueFiles({
        ...files,
        dishesCsvText: files.dishesCsvText.replace('id,restaurant_id,name', 'id,restaurant,name'),
      }),
    ).toThrow('header');

    const duplicateIds = JSON.parse(files.dishesJsonText) as Record<string, unknown>[];
    if (duplicateIds[1] !== undefined) duplicateIds[1].id = 'D0001';
    expect(() =>
      parseCatalogueFiles({
        ...files,
        dishesJsonText: JSON.stringify(duplicateIds),
        dishesCsvText: files.dishesCsvText.replace('\nD0002,', '\nD0001,'),
      }),
    ).toThrow('Duplicate D IDs');
  });
});

describe('dataset loading and checksum verification', () => {
  it('loads a verified source directory and computes an archive digest when no archive is used', () => {
    const directory = makeTempDirectory();
    writeDatasetFiles(directory, serializeSyntheticDataset());
    const loaded = loadCatalogueDataset({
      sourceDir: directory,
      archivePath: null,
      expectedArchiveSha256: null,
      expectedFileSha256: null,
    });
    expect(loaded.restaurants).toHaveLength(120);
    expect(loaded.dishes).toHaveLength(3_000);
    expect(loaded.cities).toHaveLength(6);
    expect(loaded.sourceChecksumVerified).toBe(false);
    expect(loaded.archiveSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.sourceDirectory).toBe(directory);
    expect(loaded.sourceUrl).toContain('twiggy_genie_v1.zip');
  });

  it('verifies archive and per-file checksums and fails closed on mismatch', () => {
    const directory = makeTempDirectory();
    writeDatasetFiles(directory, serializeSyntheticDataset());
    const archivePath = path.join(directory, 'archive.zip');
    const archiveBytes = Buffer.from('synthetic archive content');
    fs.writeFileSync(archivePath, archiveBytes);
    const archiveDigest = createHash('sha256').update(archiveBytes).digest('hex');

    const loaded = loadCatalogueDataset({
      sourceDir: directory,
      archivePath,
      expectedArchiveSha256: archiveDigest,
      expectedFileSha256: null,
    });
    expect(loaded.sourceChecksumVerified).toBe(true);
    expect(loaded.archiveSha256).toBe(archiveDigest);

    expect(() =>
      loadCatalogueDataset({
        sourceDir: directory,
        archivePath,
        expectedArchiveSha256: '0'.repeat(64),
        expectedFileSha256: null,
      }),
    ).toThrow('Dataset archive checksum mismatch');

    expect(() =>
      loadCatalogueDataset({
        sourceDir: directory,
        archivePath: path.join(directory, 'missing.zip'),
        expectedArchiveSha256: archiveDigest,
        expectedFileSha256: null,
      }),
    ).toThrow('Dataset archive is missing');

    expect(() =>
      loadCatalogueDataset({
        sourceDir: directory,
        archivePath: null,
        expectedArchiveSha256: null,
        expectedFileSha256: {
          'restaurants.json': '0'.repeat(64),
        },
      }),
    ).toThrow('Dataset file checksum mismatch for restaurants.json');
  });
});

describe('dataset archive download', () => {
  it('downloads, verifies, and atomically stores the archive, and rejects a checksum mismatch', async () => {
    const directory = makeTempDirectory();
    const archivePath = path.join(directory, 'nested', 'dataset.zip');
    const bytes = Buffer.from('verified archive bytes');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const fetchOk = (async () => new Response(bytes)) as unknown as typeof fetch;

    const stored = await fetchDatasetArchive({
      url: 'https://example.test/dataset.zip',
      archivePath,
      expectedSha256: digest,
      fetchImpl: fetchOk,
    });
    expect(stored).toEqual({ archivePath, archiveSha256: digest });
    expect(fs.readFileSync(archivePath).equals(bytes)).toBe(true);

    const rejectedPath = path.join(directory, 'rejected.zip');
    const fetchBad = (async () => new Response(bytes)) as unknown as typeof fetch;
    await expect(
      fetchDatasetArchive({
        url: 'https://example.test/dataset.zip',
        archivePath: rejectedPath,
        expectedSha256: '0'.repeat(64),
        fetchImpl: fetchBad,
      }),
    ).rejects.toThrow('Dataset archive checksum mismatch');
    expect(fs.existsSync(rejectedPath)).toBe(false);
  });
});
