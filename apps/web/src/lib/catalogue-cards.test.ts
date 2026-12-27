import { describe, expect, it } from 'vitest';
import {
  catalogueDisplayName,
  menuCardFromResult,
  mergeMenuCard,
  restaurantCardsFromSearch,
} from './catalogue-cards.js';

const restaurant = {
  id: 'R001',
  name: 'Actual Restaurant',
  cuisine: 'South Indian',
  cityName: 'Delhi',
  rating: 4.5,
  isOpen: true,
  matchingDishCount: 3,
};

describe('interactive catalogue card projection', () => {
  it('hides only the synthetic catalogue prefix at the presentation boundary', () => {
    expect(catalogueDisplayName('Demo Marigold Millet House')).toBe('Marigold Millet House');
    expect(catalogueDisplayName('Demo Spinach Corn Flatbread')).toBe('Spinach Corn Flatbread');
    expect(catalogueDisplayName('Demoist Cafe')).toBe('Demoist Cafe');
    expect(catalogueDisplayName('Actual Restaurant')).toBe('Actual Restaurant');
  });

  it('normalizes synthetic restaurant and dish names when projecting menu cards', () => {
    const menu = menuCardFromResult({
      restaurant: { ...restaurant, name: 'Demo Marigold Millet House' },
      dishes: [
        {
          id: 'D001',
          name: 'Demo Spinach Corn Flatbread',
          pricePaise: 18_000,
          etaMinutes: 24,
          spiceLevel: 3,
          vegType: 'veg',
          jainFriendly: false,
          allergens: [],
          allergenDataStatus: 'KNOWN',
          rating: 4.6,
          prepMinutes: 12,
        },
      ],
    });

    expect(menu).toMatchObject({
      restaurant: { name: 'Marigold Millet House' },
      dishes: [{ id: 'D001', name: 'Spinach Corn Flatbread' }],
    });
  });

  it('builds restaurant cards from structured search results without fabricating catalogue data', () => {
    const cards = restaurantCardsFromSearch(
      {
        restaurants: [
          { restaurant, etaMinutes: 24 },
          { restaurant: { id: 'R002', name: 'Incomplete result' } },
        ],
      },
      { ignoreBudget: true },
    );

    expect(cards).toEqual([
      {
        restaurant: { ...restaurant, etaMinutes: 24 },
        dishes: [],
        menuLoaded: false,
        limits: { ignoreBudget: true },
      },
    ]);
  });

  it('loads the real menu into its matching restaurant card with prices and dish details', () => {
    const searchCards = restaurantCardsFromSearch({ restaurants: [{ restaurant }] });
    const menu = menuCardFromResult({
      restaurant,
      dishes: [
        {
          id: 'D001',
          name: 'Masala Dosa',
          pricePaise: 18_000,
          etaMinutes: 24,
          spiceLevel: 3,
          vegType: 'veg',
          jainFriendly: false,
          allergens: ['milk'],
          allergenDataStatus: 'KNOWN',
          rating: 4.6,
          prepMinutes: 12,
        },
      ],
    });

    expect(menu).toBeDefined();
    const loaded = mergeMenuCard(searchCards, menu!);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      menuLoaded: true,
      restaurant: { id: 'R001', name: 'Actual Restaurant' },
      dishes: [{ id: 'D001', name: 'Masala Dosa', pricePaise: 18_000, allergens: ['milk'] }],
    });
  });
});
