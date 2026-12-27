import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { createPrismaClient } from './client.js';
import { seedDemoCatalogue } from './demo-catalogue.js';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../../.env'), quiet: true });

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED_PRODUCTION !== 'true') {
  throw new Error(
    'Production demo seeding is disabled. Set ALLOW_DEMO_SEED_PRODUCTION=true only for an explicitly approved one-off run.',
  );
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to seed the demo catalogue.');
}

const prisma = createPrismaClient(databaseUrl);

try {
  const result = await seedDemoCatalogue(prisma);
  console.log(
    JSON.stringify(
      {
        cityReused: 'Bengaluru',
        ...result,
        note: 'Only fictional demo catalogue records were created; existing rows were not updated.',
      },
      null,
      2,
    ),
  );
} finally {
  await prisma.$disconnect();
}
