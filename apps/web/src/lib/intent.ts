const cuisines = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;

export interface FoodIntent {
  cuisine?: (typeof cuisines)[number];
  maxBudgetRupees?: number;
  maxDishPriceRupees?: number;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  quantity?: number;
  query?: string;
  intent: 'search' | 'cart' | 'quantity' | 'remove' | 'preview' | 'clarify';
}

export function understandFoodRequest(text: string): FoodIntent {
  const normalized = text.toLowerCase();
  const cuisine = cuisines.find((value) => normalized.includes(value.toLowerCase()));
  const budgetMatch = normalized.match(/(?:under|below|less than|max(?:imum)?)\s*₹?\s*(\d+)/i);
  const etaMatch = normalized.match(/(?:within|in|under)\s*(\d+)\s*(?:min|minute)/i);
  const quantityMatch = normalized.match(
    /\b(?:make it|set it to|change it to)\s*(\d+|one|two|three|four|five)\b/i,
  );
  const isRemove = /\b(remove|delete|take .* out)\b/i.test(normalized);
  const isPreview = /\b(preview|checkout|review my order|show my order)\b/i.test(normalized);
  const isCart = /\b(cart|basket)\b/i.test(normalized);
  const asksForDinnerWithoutChoice =
    /\b(order|find|pick|suggest)\b/i.test(normalized) &&
    !cuisine &&
    !/\b(biryani|dosa|idli|paneer|rice|noodle|pizza|burger|salad|dessert|chicken|fish)\b/i.test(
      normalized,
    ) &&
    /\b(dinner|food|something|anything)\b/i.test(normalized);

  if (quantityMatch) {
    const numberWords: Record<string, number> = {
      one: 1,
      two: 2,
      three: 3,
      four: 4,
      five: 5,
    };
    const raw = quantityMatch[1]!.toLowerCase();
    return {
      intent: 'quantity' as const,
      quantity: numberWords[raw] ?? Number(raw),
    };
  }
  if (isRemove) return { intent: 'remove' };
  if (isPreview) return { intent: 'preview' };
  if (isCart) return { intent: 'cart' };
  if (asksForDinnerWithoutChoice) return { intent: 'clarify' };

  const maxBudgetRupees = budgetMatch ? Number(budgetMatch[1]) : undefined;
  const maxEtaMinutes = etaMatch ? Number(etaMatch[1]) : undefined;
  const spicy = /\b(spicy|hot|fiery)\b/i.test(normalized);
  const query = normalized
    .replace(
      /\b(order|find|search|show|suggest|me|something|anything|spicy|hot|fiery|under|below|less than|within|arrives?|arrive|in|minutes?|mins?)\b/gi,
      ' ',
    )
    .replace(/₹?\s*\d+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(cuisine ? new RegExp(cuisine.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig') : /$^/, ' ')
    .trim();
  return {
    intent: 'search',
    ...(cuisine ? { cuisine } : {}),
    ...(maxBudgetRupees ? { maxBudgetRupees, maxDishPriceRupees: maxBudgetRupees } : {}),
    ...(maxEtaMinutes ? { maxEtaMinutes } : {}),
    ...(spicy ? { minSpiceLevel: 2 } : {}),
    ...(query.length > 1 ? { query: query.slice(0, 100) } : {}),
  };
}

export function safeSummary(value: Record<string, unknown>): Record<string, unknown> {
  const omit = /confirmationId|token|secret|password|authorization/i;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !omit.test(key))
      .slice(0, 20),
  );
}
