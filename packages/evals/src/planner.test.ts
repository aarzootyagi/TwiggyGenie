import { describe, expect, it } from 'vitest';
import { planIntent } from './planner.js';

describe('deterministic dataset-intent planner', () => {
  it('extracts independent cuisine and dish constraints without using expected outcomes', () => {
    expect(planIntent('chicken biryani for two', 'Mumbai')).toMatchObject({
      filters: { city: 'Mumbai', cuisine: 'Biryani' },
      dishQuery: 'chicken',
      actionable: true,
    });
    expect(planIntent('order 10 paneer biryanis for the office', 'Pune')).toMatchObject({
      filters: { city: 'Pune', cuisine: 'Biryani' },
      dishQuery: 'paneer biryani',
      actionable: true,
    });
  });

  it('removes budget, ETA, allergy and preference language from dish-name search', () => {
    expect(
      planIntent(
        'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
        'Bengaluru',
      ),
    ).toMatchObject({
      filters: {
        city: 'Bengaluru',
        maxBudgetRupees: 300,
        maxDishPriceRupees: 300,
        maxEtaMinutes: 30,
        minSpiceLevel: 3,
      },
      actionable: true,
    });
    expect(
      planIntent('a vegetarian dinner without dairy under 350', 'Delhi').dishQuery,
    ).toBeUndefined();
  });

  it('recognizes missing context as non-actionable and does not invent a dish', () => {
    expect(planIntent('something nice', 'Delhi').actionable).toBe(false);
    expect(planIntent('make it two', 'Pune').actionable).toBe(false);
  });

  it('uses the structured cuisine filter for a dish-family phrase', () => {
    expect(planIntent('egg fried rice please', 'Chennai')).toMatchObject({
      filters: { cuisine: 'Chinese' },
      dishQuery: 'egg fried rice',
    });
  });
});
