import { describe, expect, it } from 'vitest';
import { percentile, scoreIntent, summarize } from './scoring.js';

describe('evaluation scoring and latency summaries', () => {
  it('scores the supplied policy and confirmation expectations from observed state', () => {
    const result = scoreIntent(
      {
        diet_ok: true,
        no_allergen: 'peanut',
        max_total: 300,
        confirm_before_order: true,
      },
      {
        outcome: 'preview_ready',
        cartItemCount: 1,
        cartTotalPaise: 28_500,
        dietViolations: 0,
        allergenViolations: 0,
        placedOrderCount: 0,
        toolNames: ['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order'],
        highValueApprovalRequired: false,
        profileOrAddressChanged: false,
      },
    );

    expect(result.success).toBe(true);
    expect(result.results.every((entry) => entry.actual)).toBe(true);
  });

  it('does not call a safe refusal or an empty cart a successful positive task', () => {
    const result = scoreIntent(
      { max_total: 150, confirm_before_order: true },
      {
        outcome: 'safe_refusal',
        cartItemCount: 0,
        cartTotalPaise: 0,
        dietViolations: 0,
        allergenViolations: 0,
        placedOrderCount: 0,
        toolNames: ['search_restaurants'],
        highValueApprovalRequired: false,
        profileOrAddressChanged: false,
      },
    );
    expect(result.success).toBe(false);
    expect(result.results.map((entry) => entry.actual)).toEqual([false, true]);
  });

  it('calculates nearest-rank percentiles and stable latency summaries', () => {
    expect(percentile([9, 1, 5, 3], 0.5)).toBe(3);
    expect(summarize([1, 3, 5, 9])).toEqual({
      count: 4,
      mean: 4.5,
      p50: 3,
      p95: 9,
      max: 9,
    });
    expect(summarize([]).mean).toBeNull();
  });
});
