import { describe, expect, it } from 'vitest';
import {
  applyRestaurantStreamEvent,
  extractRestaurantCardPayload,
  type RestaurantStreamEvent,
} from './restaurant-results.js';
import type { CardGroup } from './catalogue-cards.js';

const cards: CardGroup[] = [
  {
    restaurant: {
      id: 'R001',
      name: 'Fable Fern Kitchen',
      cuisine: 'South Indian',
      cityName: 'Bengaluru',
      rating: 4.4,
      isOpen: true,
      matchingDishCount: 4,
    },
    dishes: [],
    menuLoaded: false,
  },
  {
    restaurant: {
      id: 'R002',
      name: 'Marigold Millet House',
      cuisine: 'Healthy',
      cityName: 'Bengaluru',
      rating: 4.5,
      isOpen: true,
      matchingDishCount: 3,
    },
    dishes: [],
    menuLoaded: false,
  },
];

const screenshotStyleTable = [
  'Restaurant Cards',
  '',
  '| Restaurant | Cuisine | Rating | Matching Dish Count |',
  '| --- | --- | ---: | ---: |',
  '| Fable Fern Kitchen | South Indian | 4.4 | 4 |',
  '| Marigold Millet House | Healthy | 4.5 | 3 |',
].join('\n');
const introduction = 'I found 2 restaurants matching your preferences. Explore their menus below.';

function streamEvent(type: string, data: Record<string, unknown> = {}): RestaurantStreamEvent {
  return { type, ...data };
}

describe('restaurant cards and assistant stream', () => {
  it('reproduces streamed Restaurant Cards Markdown followed by structured cards', () => {
    let message = { role: 'assistant' as const, text: '' };
    for (const delta of screenshotStyleTable.match(/.{1,17}/gs) ?? []) {
      message = applyRestaurantStreamEvent(message, streamEvent('delta', { text: delta }));
    }
    expect(message.text).toBe(screenshotStyleTable);

    message = applyRestaurantStreamEvent(
      message,
      streamEvent('results', { cards: { options: cards, limits: { maxEtaMinutes: 30 } } }),
    );

    expect(message.text).toBe(introduction);
    expect(message.text).not.toContain('Fable Fern Kitchen');
    expect(message.text).not.toContain('Marigold Millet House');
    expect(message.cards).toEqual(cards);
    expect(message.cards?.[0]?.restaurant.matchingDishCount).toBe(4);
  });

  it('extracts cards and limits from nested result envelopes without changing card data', () => {
    const nested = {
      data: { payload: { results: { options: cards, limits: { maxEtaMinutes: 35 } } } },
    };
    const payload = extractRestaurantCardPayload<CardGroup>(
      streamEvent('results', { cards: nested }),
    );

    expect(payload?.groups).toEqual(cards);
    expect(payload?.limits).toEqual({ maxEtaMinutes: 35 });
  });

  it('keeps the introduction when final message events and deltas arrive after cards', () => {
    let message = applyRestaurantStreamEvent(
      { role: 'assistant' as const, text: '' },
      streamEvent('results', { cards: { options: cards } }),
    );
    message = applyRestaurantStreamEvent(
      message,
      streamEvent('final_message', { message: { content: screenshotStyleTable } }),
    );
    message = applyRestaurantStreamEvent(
      message,
      streamEvent('delta', { text: screenshotStyleTable }),
    );

    expect(message.text).toBe(introduction);
    expect(message.cards).toEqual(cards);
  });

  it('replaces a final message if structured cards arrive afterward', () => {
    let message = applyRestaurantStreamEvent(
      { role: 'assistant' as const, text: '' },
      streamEvent('message', { content: screenshotStyleTable }),
    );
    expect(message.text).toBe(screenshotStyleTable);

    message = applyRestaurantStreamEvent(
      message,
      streamEvent('results', { cards: { options: cards } }),
    );

    expect(message.text).toBe(introduction);
    expect(message.cards).toEqual(cards);
  });

  it('keeps ordinary streamed conversation when no structured cards are present', () => {
    let message = applyRestaurantStreamEvent(
      { role: 'assistant' as const, text: '' },
      streamEvent('delta', { text: 'You’re welcome' }),
    );
    message = applyRestaurantStreamEvent(
      message,
      streamEvent('final', { text: 'You’re welcome!' }),
    );

    expect(message.text).toBe('You’re welcome!');
    expect(message.cards).toBeUndefined();
  });
});
