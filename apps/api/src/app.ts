import { createLogger, loadApiEnv, type ApiEnv } from '@twiggy/config';
import { createPrismaClient, type PrismaClient } from '@twiggy/db';
import cors from '@fastify/cors';
import Fastify from 'fastify';

export interface ApiAppOptions {
  env?: ApiEnv;
  prisma?: PrismaClient;
}

export async function buildApiApp(options: ApiAppOptions = {}) {
  const env = options.env ?? loadApiEnv();
  const logger = createLogger('api', { level: env.LOG_LEVEL });
  const app = Fastify({ loggerInstance: logger });

  const prisma = options.prisma ?? createPrismaClient(env.DATABASE_URL);
  const ownsPrisma = options.prisma === undefined;

  await app.register(cors, {
    origin: env.WEB_ORIGIN,
    credentials: true,
  });

  app.addHook('onClose', async () => {
    if (ownsPrisma) {
      await prisma.$disconnect();
    }
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'api',
    version: '0.1.0',
  }));

  app.get('/ready', async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return {
        status: 'ok',
        service: 'api',
        database: 'ok',
      };
    } catch (error) {
      app.log.error({ err: error }, 'database readiness check failed');
      return reply.code(503).send({
        status: 'unavailable',
        service: 'api',
        database: 'unavailable',
      });
    }
  });

  return app;
}
