import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { config as loadDotenv } from 'dotenv';
import { createPrismaClient } from './client.js';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../../.env'), quiet: true });

describe('PostgreSQL and Prisma baseline', () => {
  it('connects to the test database and queries the migrated baseline table', async () => {
    const databaseUrl = process.env.TEST_DATABASE_URL;
    expect(databaseUrl, 'TEST_DATABASE_URL must be set').toBeTruthy();

    const prisma = createPrismaClient(databaseUrl as string);
    try {
      const result = await prisma.$queryRaw<Array<{ one: number }>>`SELECT 1 AS one`;
      expect(Number(result[0]?.one)).toBe(1);

      const metadataCount = await prisma.systemMetadata.count();
      expect(metadataCount).toBeGreaterThanOrEqual(0);
    } finally {
      await prisma.$disconnect();
    }
  });
});
