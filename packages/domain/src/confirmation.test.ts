import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIRMATION_TTL_MINUTES,
  DomainError,
  HIGH_VALUE_ORDER_THRESHOLD_PAISE,
  assertConfirmationUsable,
  buildCartFingerprint,
  canonicalJson,
  confirmationExpiry,
  generateOpaqueToken,
  generatePreviewId,
  hashToken,
  requiresHighValueApproval,
  type ConfirmationContext,
  type ConfirmationRecordView,
} from './index.js';

function expectDomainError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DomainError);
  expect((caught as DomainError).code).toBe(code);
}

const now = new Date('2026-12-23T12:00:00.000Z');

function confirmation(overrides: Partial<ConfirmationRecordView> = {}): ConfirmationRecordView {
  return {
    userId: 'user-1',
    cartId: 'cart-1',
    cartVersion: 3,
    profileVersion: 2,
    cartFingerprint: 'a'.repeat(64),
    totalPaise: 50000,
    status: 'PENDING',
    expiresAt: new Date(now.getTime() + 10 * 60_000),
    requiresHighValueApproval: false,
    highValueApprovedAt: null,
    highValueApprovalChannel: null,
    ...overrides,
  };
}

function context(overrides: Partial<ConfirmationContext> = {}): ConfirmationContext {
  return {
    callerUserId: 'user-1',
    cartId: 'cart-1',
    cartVersion: 3,
    profileVersion: 2,
    cartFingerprint: 'a'.repeat(64),
    totalPaise: 50000,
    now,
    ...overrides,
  };
}

describe('confirmation tokens and binding', () => {
  it('generates opaque random tokens, stable hashes, UUID preview IDs, and expiry dates', () => {
    const first = generateOpaqueToken();
    const second = generateOpaqueToken();
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashToken(first)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(first)).toBe(hashToken(first));
    expect(hashToken(first)).not.toBe(hashToken(second));
    expect(generatePreviewId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(generateOpaqueToken(16)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expectDomainError(() => generateOpaqueToken(8), 'INVALID_ARGUMENT');
    expectDomainError(() => generateOpaqueToken(16.5), 'INVALID_ARGUMENT');

    expect(confirmationExpiry(now)).toEqual(
      new Date(now.getTime() + DEFAULT_CONFIRMATION_TTL_MINUTES * 60_000),
    );
    expect(confirmationExpiry(now, 1)).toEqual(new Date(now.getTime() + 60_000));
    expect(confirmationExpiry(now, 60)).toEqual(new Date(now.getTime() + 60 * 60_000));
    expectDomainError(() => confirmationExpiry(now, 0), 'INVALID_ARGUMENT');
    expectDomainError(() => confirmationExpiry(now, 61), 'INVALID_ARGUMENT');
    expectDomainError(() => confirmationExpiry(new Date(Number.NaN)), 'INVALID_ARGUMENT');
  });

  it('requires high-value approval strictly above the threshold', () => {
    expect(HIGH_VALUE_ORDER_THRESHOLD_PAISE).toBe(200000);
    expect(requiresHighValueApproval(0)).toBe(false);
    expect(requiresHighValueApproval(200000)).toBe(false);
    expect(requiresHighValueApproval(200001)).toBe(true);
    expectDomainError(() => requiresHighValueApproval(-1), 'INVALID_ARGUMENT');
    expectDomainError(() => requiresHighValueApproval(1.5), 'INVALID_ARGUMENT');
  });

  it('serializes canonical JSON and fingerprints deterministic payloads', () => {
    expect(
      canonicalJson({
        z: 1,
        a: undefined,
        nested: { b: new Date('2026-01-01T00:00:00.000Z'), a: [2, 1, null] },
      }),
    ).toBe('{"nested":{"a":[2,1,null],"b":"2026-01-01T00:00:00.000Z"},"z":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(buildCartFingerprint({ a: 1, b: 2 })).toBe(buildCartFingerprint({ b: 2, a: 1 }));
    expect(buildCartFingerprint({ a: 1 })).not.toBe(buildCartFingerprint({ a: 2 }));
    expectDomainError(() => canonicalJson({ a: Number.POSITIVE_INFINITY }), 'INVALID_ARGUMENT');
    expectDomainError(() => canonicalJson({ a: () => 1 }), 'INVALID_ARGUMENT');
  });

  it('accepts a valid pending confirmation with matching context', () => {
    expect(() => assertConfirmationUsable(confirmation(), context())).not.toThrow();
    expect(() =>
      assertConfirmationUsable(
        confirmation({
          totalPaise: 200001,
          requiresHighValueApproval: true,
          highValueApprovedAt: now,
          highValueApprovalChannel: 'WEB_UI',
        }),
        context({ totalPaise: 200001 }),
      ),
    ).not.toThrow();
  });

  it('rejects wrong user, consumed, invalidated, expired, and changed cart bindings', () => {
    expectDomainError(
      () => assertConfirmationUsable(confirmation(), context({ callerUserId: 'user-2' })),
      'CONFIRMATION_INVALID',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ status: 'CONSUMED' }), context()),
      'CONFIRMATION_USED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ status: 'INVALIDATED' }), context()),
      'CART_CHANGED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ status: 'EXPIRED' }), context()),
      'CONFIRMATION_EXPIRED',
    );
    expectDomainError(
      () =>
        assertConfirmationUsable(
          confirmation({ expiresAt: new Date(now.getTime() - 1) }),
          context(),
        ),
      'CONFIRMATION_EXPIRED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ expiresAt: now }), context()),
      'CONFIRMATION_EXPIRED',
    );

    expectDomainError(
      () => assertConfirmationUsable(confirmation({ cartId: 'cart-2' }), context()),
      'CART_CHANGED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ cartVersion: 4 }), context()),
      'CART_CHANGED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ profileVersion: 3 }), context()),
      'CART_CHANGED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ cartFingerprint: 'b'.repeat(64) }), context()),
      'CART_CHANGED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation({ totalPaise: 50001 }), context()),
      'CART_CHANGED',
    );
    expectDomainError(
      () => assertConfirmationUsable(confirmation(), context({ now: new Date(Number.NaN) })),
      'INVALID_ARGUMENT',
    );
  });

  it('requires trusted high-value approval even when only the total crosses the threshold', () => {
    expectDomainError(
      () =>
        assertConfirmationUsable(
          confirmation({ totalPaise: 200001, requiresHighValueApproval: false }),
          context({ totalPaise: 200001 }),
        ),
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
    );
    expectDomainError(
      () =>
        assertConfirmationUsable(
          confirmation({ totalPaise: 200001, requiresHighValueApproval: true }),
          context({ totalPaise: 200001 }),
        ),
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
    );
    expectDomainError(
      () =>
        assertConfirmationUsable(
          confirmation({
            totalPaise: 200001,
            requiresHighValueApproval: true,
            highValueApprovedAt: now,
            highValueApprovalChannel: null,
          }),
          context({ totalPaise: 200001 }),
        ),
      'CONFIRMATION_INVALID',
    );
  });
});
