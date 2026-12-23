import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'prisma/config';

const configDir = path.dirname(fileURLToPath(import.meta.url));

loadDotenv({ path: path.resolve(configDir, '../../.env'), quiet: true });

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://twiggy:twiggy_local_dev@localhost:5432/twiggy_genie?schema=public';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: databaseUrl,
  },
});
