import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPrismaClient, importCatalogue, loadCatalogueDataset } from '@twiggy/db';
import { resetAllTestData } from '../../../packages/db/src/testing/database.js';
import { serializeSyntheticDataset } from '../../../packages/db/src/import/test-fixtures.js';

export default async function globalSetup() {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for browser E2E tests.');
  const parsed = new URL(databaseUrl);
  if (
    !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) ||
    parsed.pathname !== '/twiggy_genie_test'
  ) {
    throw new Error('Refusing to reset anything except the local twiggy_genie_test database.');
  }

  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-e2e-catalogue-'));
  const files = serializeSyntheticDataset();
  fs.writeFileSync(path.join(sourceDir, 'restaurants.json'), files.restaurantsJsonText);
  fs.writeFileSync(path.join(sourceDir, 'restaurants.csv'), files.restaurantsCsvText);
  fs.writeFileSync(path.join(sourceDir, 'dishes.json'), files.dishesJsonText);
  fs.writeFileSync(path.join(sourceDir, 'dishes.csv'), files.dishesCsvText);

  const prisma = createPrismaClient(databaseUrl);
  try {
    await resetAllTestData(prisma);
    const dataset = loadCatalogueDataset({
      sourceDir,
      archivePath: null,
      expectedArchiveSha256: null,
      expectedFileSha256: null,
    });
    await importCatalogue(prisma, { dataset });
  } finally {
    await prisma.$disconnect();
    fs.rmSync(sourceDir, { recursive: true, force: true });
  }
}
