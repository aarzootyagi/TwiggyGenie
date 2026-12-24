import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { createPrismaClient } from '../client.js';
import { importCatalogue } from './catalogue-import.js';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../../../.env'), quiet: true });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required to import the catalogue.');
  process.exit(1);
}

const prisma = createPrismaClient(databaseUrl);

try {
  const report = await importCatalogue(prisma);
  console.log(
    JSON.stringify(
      {
        importId: report.importId,
        sourceUrl: report.sourceUrl,
        archiveSha256: report.archiveSha256,
        sourceChecksumVerified: report.sourceChecksumVerified,
        cities: report.cityCount,
        restaurants: report.restaurantCount,
        dishes: report.dishCount,
        dishAllergens: report.dishAllergenCount,
        knownAllergenDishes: report.knownAllergenDishCount,
        unknownAllergenDishes: report.unknownAllergenDishCount,
        warnings: report.warnings.length,
        startedAt: report.startedAt.toISOString(),
        completedAt: report.completedAt.toISOString(),
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(
    `Catalogue import failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
