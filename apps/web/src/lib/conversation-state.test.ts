import { beforeEach, describe, expect, it } from 'vitest';
import { openConversationState, sealConversationState } from './conversation-state.js';

describe('encrypted conversation state', () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = 'phase-five-test-secret-with-more-than-32-characters';
  });

  it('stores pending confirmation data as an authenticated encrypted envelope', () => {
    const pendingPreview = {
      previewId: 'preview-id',
      confirmationId: 'one-time-private-confirmation-value',
      expiresAt: Date.now() + 60_000,
      highValueApproved: false,
    };
    const sealed = sealConversationState({ pendingPreview });
    expect(JSON.stringify(sealed)).not.toContain(pendingPreview.confirmationId);
    expect(openConversationState(sealed)).toEqual({ pendingPreview });
  });

  it('keeps a temporary search city in encrypted conversation state', () => {
    const sealed = sealConversationState({
      activeConstraints: { city: 'Pune', maxBudgetRupees: 400 },
    });

    expect(openConversationState(sealed)).toEqual({
      activeConstraints: { city: 'Pune', maxBudgetRupees: 400 },
    });
  });

  it('fails closed when an envelope is tampered with or has an unknown shape', () => {
    const sealed = sealConversationState({
      pendingPreview: {
        previewId: 'p',
        confirmationId: 'c',
        expiresAt: 1,
        highValueApproved: false,
      },
    });
    expect(openConversationState({ ...sealed, ciphertext: `${sealed.ciphertext}x` })).toEqual({});
    expect(openConversationState({ confirmationId: 'not-trusted' })).toEqual({});
  });
});
