import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DomainError } from './domain-error.js';

export const HIGH_VALUE_ORDER_THRESHOLD_PAISE = 200_000;
export const DEFAULT_CONFIRMATION_TTL_MINUTES = 10;

export type ConfirmationStatusValue = 'PENDING' | 'CONSUMED' | 'INVALIDATED' | 'EXPIRED';

export interface ConfirmationRecordView {
  userId: string;
  cartId: string;
  cartVersion: number;
  profileVersion: number;
  cartFingerprint: string;
  totalPaise: number;
  status: ConfirmationStatusValue;
  expiresAt: Date;
  requiresHighValueApproval: boolean;
  highValueApprovedAt: Date | null;
  highValueApprovalChannel?: 'WEB_UI' | 'MCP_ELICITATION' | 'TEST' | null;
}

export interface ConfirmationContext {
  callerUserId: string;
  cartId: string;
  cartVersion: number;
  profileVersion: number;
  cartFingerprint: string;
  totalPaise: number;
  now: Date;
}

export function generateOpaqueToken(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      'Opaque tokens require at least 128 bits of entropy.',
    );
  }
  return randomBytes(byteLength).toString('base64url');
}

export function generatePreviewId(): string {
  return randomUUID();
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function requiresHighValueApproval(totalPaise: number): boolean {
  if (!Number.isInteger(totalPaise) || totalPaise < 0) {
    throw new DomainError('INVALID_ARGUMENT', 'Total must be a non-negative integer.');
  }
  return totalPaise > HIGH_VALUE_ORDER_THRESHOLD_PAISE;
}

export function confirmationExpiry(now: Date, ttlMinutes = DEFAULT_CONFIRMATION_TTL_MINUTES): Date {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new DomainError('INVALID_ARGUMENT', 'now must be a valid date.');
  }
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 60) {
    throw new DomainError('INVALID_ARGUMENT', 'Confirmation TTL must be between 1 and 60 minutes.');
  }
  return new Date(now.getTime() + ttlMinutes * 60_000);
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null) {
    return null;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        ordered[key] = canonicalizeValue(entry);
      }
    }
    return ordered;
  }

  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new DomainError('INVALID_ARGUMENT', 'Fingerprint payload contains a non-finite number.');
  }

  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  throw new DomainError('INVALID_ARGUMENT', 'Fingerprint payload contains an unsupported value.');
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function buildCartFingerprint(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}

export function assertConfirmationUsable(
  confirmation: ConfirmationRecordView,
  context: ConfirmationContext,
): void {
  if (!(context.now instanceof Date) || Number.isNaN(context.now.getTime())) {
    throw new DomainError('INVALID_ARGUMENT', 'now must be a valid date.');
  }

  if (confirmation.userId !== context.callerUserId) {
    throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid.');
  }

  if (confirmation.status === 'CONSUMED') {
    throw new DomainError('CONFIRMATION_USED', 'Confirmation has already been used.');
  }

  if (confirmation.status === 'INVALIDATED') {
    throw new DomainError('CART_CHANGED', 'Cart changed after this preview was created.');
  }

  if (
    confirmation.status === 'EXPIRED' ||
    context.now.getTime() >= confirmation.expiresAt.getTime()
  ) {
    throw new DomainError('CONFIRMATION_EXPIRED', 'Confirmation has expired.');
  }

  if (
    confirmation.cartId !== context.cartId ||
    confirmation.cartVersion !== context.cartVersion ||
    confirmation.profileVersion !== context.profileVersion ||
    confirmation.cartFingerprint !== context.cartFingerprint ||
    confirmation.totalPaise !== context.totalPaise
  ) {
    throw new DomainError(
      'CART_CHANGED',
      'Cart or profile changed after this preview was created.',
    );
  }

  const highValueRequired =
    confirmation.requiresHighValueApproval || requiresHighValueApproval(confirmation.totalPaise);

  if (highValueRequired && confirmation.highValueApprovedAt === null) {
    throw new DomainError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      'This order requires an additional trusted confirmation.',
      { totalPaise: confirmation.totalPaise },
    );
  }

  if (
    highValueRequired &&
    confirmation.highValueApprovedAt !== null &&
    confirmation.highValueApprovalChannel === null
  ) {
    throw new DomainError('CONFIRMATION_INVALID', 'Confirmation approval channel is missing.');
  }
}
