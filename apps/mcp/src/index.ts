import path from 'node:path';
import { config as loadDotenv } from 'dotenv';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../../.env'), quiet: true });

const [{ loadMcpEnv }, { buildMcpApp }] = await Promise.all([
  import('@twiggy/config'),
  import('./app.js'),
]);

const env = loadMcpEnv();
const app = await buildMcpApp({ env });

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  app.log.info({ signal }, 'shutting down MCP service');
  try {
    await app.close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'MCP service shutdown failed');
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
  await app.listen({ port: env.MCP_PORT, host: env.MCP_HOST });
  app.log.info({ port: env.MCP_PORT, host: env.MCP_HOST }, 'Twiggy MCP service listening');
} catch (error) {
  app.log.error({ err: error }, 'Twiggy MCP service failed to start');
  process.exit(1);
}
