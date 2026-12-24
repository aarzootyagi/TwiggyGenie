import { describe, expect, it } from 'vitest';
import { understandFoodRequest } from './intent.js';

describe('Genie request interpretation', () => {
  it('extracts supported cuisine, budget, ETA, and spice constraints', () => {
    expect(understandFoodRequest('Find spicy South Indian under ₹300 within 30 minutes')).toEqual({
      intent: 'search',
      cuisine: 'South Indian',
      maxBudgetRupees: 300,
      maxDishPriceRupees: 300,
      maxEtaMinutes: 30,
      minSpiceLevel: 2,
    });
  });

  it('asks for a material choice when dinner has no cuisine or dish hint', () => {
    expect(understandFoodRequest('Order me something for dinner')).toEqual({ intent: 'clarify' });
  });

  it('recognizes safe cart edits and preview requests without placing orders', () => {
    expect(understandFoodRequest('make it two').quantity).toBe(2);
    expect(understandFoodRequest('remove that')).toMatchObject({ intent: 'remove' });
    expect(understandFoodRequest('preview my order')).toMatchObject({ intent: 'preview' });
  });
});
