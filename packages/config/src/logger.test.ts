import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';

describe('logger redaction', () => {
  it('redacts secrets at top level and one level deep', () => {
    const lines: string[] = [];
    const logger = createLogger('config-test', {
      level: 'info',
      destination: {
        write(message: string) {
          lines.push(message);
        },
      },
    });

    logger.info(
      {
        token: 'top-secret-token',
        safe: 'visible-value',
        nested: { password: 'hidden-password', confirmationId: 'confirmation-secret' },
      },
      'redaction test',
    );

    const output = lines.join('').trim();
    const parsed = JSON.parse(output) as Record<string, unknown>;

    expect(output).not.toContain('top-secret-token');
    expect(output).not.toContain('hidden-password');
    expect(output).not.toContain('confirmation-secret');
    expect(parsed.token).toBe('[REDACTED]');
    expect(parsed.safe).toBe('visible-value');
    expect((parsed.nested as Record<string, unknown>).password).toBe('[REDACTED]');
    expect((parsed.nested as Record<string, unknown>).confirmationId).toBe('[REDACTED]');
  });
});
