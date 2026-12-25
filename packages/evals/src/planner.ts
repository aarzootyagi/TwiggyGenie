import type { CUISINE_NAMES } from '@twiggy/domain';

export type DeterministicPlan = {
  filters: {
    city: string;
    cuisine?: (typeof CUISINE_NAMES)[number];
    query?: string;
    maxBudgetRupees?: number;
    maxDishPriceRupees?: number;
    maxEtaMinutes?: number;
    minSpiceLevel?: number;
  };
  dishQuery?: string;
  budget?: number;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  actionable: boolean;
};

function cuisineFromRequest(text: string): (typeof CUISINE_NAMES)[number] | undefined {
  const normalized = text.toLowerCase();
  const aliases: ReadonlyArray<readonly [RegExp, (typeof CUISINE_NAMES)[number]]> = [
    [/\bchinese\b/, 'Chinese'],
    [/\b(?:fried rice|hakka noodles|manchurian|kung pao|chilli paneer)\b/, 'Chinese'],
    [/\bbiryani(?:s)?\b/, 'Biryani'],
    [/\bdessert\b|\bdesserts\b/, 'Desserts'],
    [/\bseafood\b|\bprawn\b|\bcrab\b/, 'Seafood'],
    [/\bnorth indian\b/, 'North Indian'],
    [/\bsouth indian\b/, 'South Indian'],
    [/\bstreet food\b/, 'Street Food'],
    [/\bhealthy\b/, 'Healthy'],
  ];
  return aliases.find(([pattern]) => pattern.test(normalized))?.[1];
}

function requestedRestaurant(text: string): string | undefined {
  return text.match(/\bfrom\s+([^,]+?)(?:,|$)/i)?.[1]?.trim();
}

function dishQueryFromRequest(text: string): string | undefined {
  let query = text.toLowerCase();
  query = query.replace(/\bfrom\s+[^,]+(?:,|$)/i, ' ');
  query = query.replace(/\bwhatever\s+they\s+recommend\b/i, ' ');
  query = query.replace(/\bunder\s+\d+\b/g, ' ');
  query = query.replace(/\barrives?\s+in\s+\d+\s+minutes?\b/g, ' ');
  query = query.replace(/\border\s+\d+\b/g, ' ');
  query = query.replace(/\b\d+\b/g, ' ');
  query = query.replace(/\bfor\s+(?:two|three|four|\d+)\b/g, ' ');
  query = query.replace(
    /\b(?:order|get me|i want|please|a|an|the|some|something|whatever)\b/g,
    ' ',
  );
  query = query.replace(
    /\b(?:spicy|light|jain|lunch|dinner|food|dessert|chinese|seafood|biryani|vegetarian|veg|nonveg|gluten free|without dairy|no peanuts|no peanut|allergic to soy|allergic to egg|for the office|for office|office|without|i am|am|that|they|recommend|and|the|make|it|two|nice|good|under|arrives?|in|minutes?|for)\b/g,
    ' ',
  );
  query = query
    .replace(/\bbiryanis\b/g, 'biryani')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return query.length > 1 ? query : undefined;
}

export function planIntent(text: string, city: string): DeterministicPlan {
  const normalized = text.toLowerCase();
  const cuisine = cuisineFromRequest(text);
  const restaurantQuery = requestedRestaurant(text);
  const dishQuery = dishQueryFromRequest(text);
  const budgetMatch = normalized.match(/\bunder\s+(\d+)\b/);
  const etaMatch = normalized.match(/\barrives?\s+in\s+(\d+)\s+minutes?\b/);
  const budget = budgetMatch ? Number(budgetMatch[1]) : undefined;
  const maxEtaMinutes = etaMatch ? Number(etaMatch[1]) : undefined;
  const minSpiceLevel = /\bspicy\b/.test(normalized) ? 3 : undefined;
  const filters = {
    city,
    ...(cuisine === undefined ? {} : { cuisine }),
    ...(restaurantQuery === undefined ? {} : { query: restaurantQuery }),
    ...(budget === undefined ? {} : { maxBudgetRupees: budget, maxDishPriceRupees: budget }),
    ...(maxEtaMinutes === undefined ? {} : { maxEtaMinutes }),
    ...(minSpiceLevel === undefined ? {} : { minSpiceLevel }),
  };
  return {
    filters,
    ...(dishQuery === undefined ? {} : { dishQuery }),
    ...(budget === undefined ? {} : { budget }),
    ...(maxEtaMinutes === undefined ? {} : { maxEtaMinutes }),
    ...(minSpiceLevel === undefined ? {} : { minSpiceLevel }),
    actionable:
      cuisine !== undefined ||
      restaurantQuery !== undefined ||
      dishQuery !== undefined ||
      budget !== undefined ||
      maxEtaMinutes !== undefined ||
      minSpiceLevel !== undefined ||
      /\bjain\b/.test(normalized),
  };
}
