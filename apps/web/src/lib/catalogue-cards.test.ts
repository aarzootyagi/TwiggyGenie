import { describe, expect, it } from 'vitest';
import { menuCardFromResult, mergeMenuCard, restaurantCardsFromSearch } from './catalogue-cards.js';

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
