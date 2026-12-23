import path from 'node:path';
import { config as loadDotenv } from 'dotenv';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../../.env'), quiet: true });

const [{ loadApiEnv }, { buildApiApp }] = await Promise.all([
  import('@twiggy/config'),
  import('./app.js'),
]);

const env = loadApiEnv();
const app = await buildApiApp({ env });

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  app.log.info({ signal }, 'shutting down API');
  try {
    await app.close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'API shutdown failed');
    process.exit(1);
  }
};

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

try {
  await app.listen({ port: env.API_PORT, host: env.API_HOST });
  app.log.info({ port: env.API_PORT, host: env.API_HOST }, 'Twiggy API listening');
} catch (error) {
  app.log.error({ err: error }, 'Twiggy API failed to start');
  process.exit(1);
}
