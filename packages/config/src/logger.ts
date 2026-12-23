import pino, { type DestinationStream, type Logger } from 'pino';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

const REDACT_PATHS = [
  'authorization',
  'cookie',
  'password',
  'passwordHash',
  'token',
  'tokenHash',
  'confirmationId',
  'secret',
  'apiKey',
  'headers.authorization',
  'headers.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  '*.authorization',
  '*.cookie',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.tokenHash',
  '*.confirmationId',
  '*.secret',
  '*.apiKey',
];

export interface CreateLoggerOptions {
  level?: LogLevel;
  destination?: DestinationStream;
}

export function createLogger(name: string, options: CreateLoggerOptions = {}): Logger {
  const { level = 'info', destination } = options;
  const loggerOptions = {
    name,
    level,
    base: { service: name },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  return destination ? pino(loggerOptions, destination) : pino(loggerOptions);
}
