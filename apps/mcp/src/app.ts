import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createLogger, loadMcpEnv, type McpEnv } from '@twiggy/config';
import Fastify from 'fastify';

export interface McpAppOptions {
  env?: McpEnv;
}

const methodNotAllowed = {
  jsonrpc: '2.0',
  error: {
    code: -32000,
    message: 'Method not allowed.',
  },
  id: null,
} as const;

export async function buildMcpApp(options: McpAppOptions = {}) {
  const env = options.env ?? loadMcpEnv();
  const logger = createLogger('mcp', { level: env.LOG_LEVEL });
  const app = Fastify({ loggerInstance: logger });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'mcp',
    version: env.MCP_SERVER_VERSION,
  }));

  app.post('/mcp', async (request, reply) => {
    const server = new McpServer({
      name: env.MCP_SERVER_NAME,
      version: env.MCP_SERVER_VERSION,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    reply.hijack();

    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);

      reply.raw.on('close', () => {
        void transport.close().catch(() => undefined);
        void server.close().catch(() => undefined);
      });
    } catch (error) {
      app.log.error({ err: error }, 'MCP request failed');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          }),
        );
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });

  app.get('/mcp', async (_request, reply) => {
    reply.header('Allow', 'POST');
    return reply.code(405).send(methodNotAllowed);
  });

  app.delete('/mcp', async (_request, reply) => {
    reply.header('Allow', 'POST');
    return reply.code(405).send(methodNotAllowed);
  });

  return app;
}
