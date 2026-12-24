import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { hashToken } from '@twiggy/domain';

export const SESSION_COOKIE_NAME = 'tg_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export const EVAL_TOKEN_TTL_MS = 60 * 60 * 1_000;
export const BRIDGE_TOKEN_TTL_MS = 5 * 60 * 1_000;

export function generateOpaqueSecret(prefix = ''): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

export function secretHash(secret: string): string {
  return hashToken(secret);
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function syntheticEvalEmail(): string {
  return `eval-${randomUUID()}@twiggy-genie.invalid`;
}
