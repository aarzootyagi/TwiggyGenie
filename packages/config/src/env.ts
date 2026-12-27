import { z } from 'zod';

export class EnvValidationError extends Error {
  readonly issues: ReadonlyArray<{ path: string; message: string }>;

  constructor(issues: ReadonlyArray<{ path: string; message: string }>) {
    super(
      `Invalid environment configuration: ${issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join('; ')}`,
    );
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

const nodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');

const logLevelSchema = z
  .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  .default('info');

const booleanFromStringSchema = z.enum(['true', 'false']).transform((value) => value === 'true');

const httpUrlSchema = z.string().url();
const httpOriginSchema = z
  .string()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        url.pathname === '/' &&
        url.search.length === 0 &&
        url.hash.length === 0
      );
    } catch {
      return false;
    }
  }, 'Must be an HTTP(S) origin without a path, query, or fragment')
  .transform((value) => new URL(value).origin);

const postgresUrlSchema = z
  .string()
  .min(1)
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'postgresql:' || parsed.protocol === 'postgres:';
      } catch {
        return false;
      }
    },
    { message: 'Expected a postgres:// or postgresql:// URL' },
  );

const requiredSecretSchema = z.string().min(32, 'Must be at least 32 characters');

export const PRODUCTION_WEB_ORIGIN = 'https://twiggyweb-production-87cf5b0c.up.railway.app';

function withWebOriginDefault(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (source.WEB_ORIGIN !== undefined) return source;
  return {
    ...source,
    WEB_ORIGIN: source.NODE_ENV === 'production' ? PRODUCTION_WEB_ORIGIN : 'http://localhost:3000',
  };
}

const optionalSecretSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(32, 'Must be at least 32 characters').optional(),
);

const baseEnvSchema = z.object({
  NODE_ENV: nodeEnvSchema,
  LOG_LEVEL: logLevelSchema,
});

export const apiEnvSchema = baseEnvSchema
  .extend({
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    API_HOST: z.string().min(1).default('0.0.0.0'),
    DATABASE_URL: postgresUrlSchema,
    AUTH_SECRET: requiredSecretSchema,
    WEB_ORIGIN: httpOriginSchema.default('http://localhost:3000'),
    MCP_URL: httpUrlSchema.default('http://localhost:4001/mcp'),
    EVAL_MODE: booleanFromStringSchema.default(false),
    EVAL_SECRET: optionalSecretSchema,
  })
  .superRefine((env, ctx) => {
    if (env.EVAL_MODE && !env.EVAL_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['EVAL_SECRET'],
        message: 'EVAL_SECRET is required when EVAL_MODE=true',
      });
    }
  });

export const mcpEnvSchema = baseEnvSchema.extend({
  MCP_PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  MCP_HOST: z.string().min(1).default('0.0.0.0'),
  MCP_SERVER_NAME: z.string().min(1).default('twiggy-genie'),
  MCP_SERVER_VERSION: z.string().min(1).default('0.1.0'),
  MCP_ALLOWED_HOSTS: z
    .string()
    .default('localhost,127.0.0.1,[::1]')
    .transform((value) =>
      value
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean),
    ),
  MCP_ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  DATABASE_URL: postgresUrlSchema,
  WEB_ORIGIN: httpOriginSchema.default('http://localhost:3000'),
});

export const webEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    API_URL: httpUrlSchema.default('http://localhost:4000'),
    MCP_URL: httpUrlSchema.default('http://localhost:4001/mcp'),
    WEB_ORIGIN: httpOriginSchema.default('http://localhost:3000'),
    NEXT_PUBLIC_APP_NAME: z.string().min(1).default('Twiggy Genie'),
    TWIGGY_OPENCODE_LOCAL: booleanFromStringSchema.default(false),
    LLM_PROVIDER: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.enum(['openai-compatible']).optional(),
    ),
    LLM_MODEL: z.string().optional(),
    LLM_API_KEY: z.string().optional(),
    LLM_BASE_URL: httpUrlSchema.optional(),
  })
  .superRefine((env, ctx) => {
    if (env.TWIGGY_OPENCODE_LOCAL && env.NODE_ENV !== 'development') {
      ctx.addIssue({
        code: 'custom',
        path: ['TWIGGY_OPENCODE_LOCAL'],
        message: 'The local OpenCode adapter is available only in development',
      });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type McpEnv = z.infer<typeof mcpEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;

export function parseEnv<TSchema extends z.ZodType>(
  schema: TSchema,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<TSchema> {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => ({
        path: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    );
  }
  return result.data;
}

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  return parseEnv(apiEnvSchema, withWebOriginDefault(source));
}

export function loadMcpEnv(source: NodeJS.ProcessEnv = process.env): McpEnv {
  return parseEnv(mcpEnvSchema, withWebOriginDefault(source));
}

export function loadWebEnv(source: NodeJS.ProcessEnv = process.env): WebEnv {
  return parseEnv(webEnvSchema, withWebOriginDefault(source));
}
