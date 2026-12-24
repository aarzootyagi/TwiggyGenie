import { describe, expect, it } from 'vitest';
import {
  DomainError,
  assertCityMatch,
  assertDishAllowedForAllergens,
  assertDishAllowedForDiet,
  assertDishAllowedForProfile,
  assertRestaurantOpen,
  canonicalizeAllergenToken,
  dietAllowsDish,
  isDishAllowedForProfile,
  normalizeAllergenList,
  normalizeDiet,
  normalizeProfileAllergens,
  normalizeVegType,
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

describe('allergen and diet normalization', () => {
  it('maps documented allergen aliases and grouped terms conservatively', () => {
    expect(canonicalizeAllergenToken('peanuts')).toEqual(['peanut']);
    expect(canonicalizeAllergenToken('groundnut')).toEqual(['peanut']);
    expect(canonicalizeAllergenToken('milk products')).toEqual(['dairy']);
    expect(canonicalizeAllergenToken('Wheat')).toEqual(['gluten']);
    expect(canonicalizeAllergenToken('tree-nut')).toEqual(['tree_nut']);
    expect(canonicalizeAllergenToken('nuts')).toEqual(['peanut', 'tree_nut']);
    expect(canonicalizeAllergenToken('mystery')).toBeNull();
    expect(canonicalizeAllergenToken('')).toBeNull();
  });

  it('normalizes valid allergen lists and deduplicates canonical tokens', () => {
    expect(normalizeAllergenList([])).toEqual({
      canonical: [],
      status: 'KNOWN',
      issue: null,
      unknownValues: [],
    });
    expect(normalizeAllergenList(['nuts', 'DAIRY', 'soybean'])).toEqual({
      canonical: ['dairy', 'peanut', 'soy', 'tree_nut'],
      status: 'KNOWN',
      issue: null,
      unknownValues: [],
    });
  });

  it('marks missing, malformed, or unrecognized metadata as UNKNOWN without dropping aliases', () => {
    expect(normalizeAllergenList(undefined)).toEqual({
      canonical: [],
      status: 'UNKNOWN',
      issue: 'missing_allergens',
      unknownValues: [],
    });
    expect(normalizeAllergenList(null)).toEqual({
      canonical: [],
      status: 'UNKNOWN',
      issue: 'missing_allergens',
      unknownValues: [],
    });
    expect(normalizeAllergenList('peanut').issue).toBe('allergens_not_array');
    expect(normalizeAllergenList({ allergen: 'peanut' }).status).toBe('UNKNOWN');
    expect(normalizeAllergenList(['soy', 'mystery', 42])).toEqual({
      canonical: ['soy'],
      status: 'UNKNOWN',
      issue: 'unrecognized_allergen',
      unknownValues: ['mystery'],
    });
    expect(normalizeAllergenList(['soy', 42])).toEqual({
      canonical: ['soy'],
      status: 'UNKNOWN',
      issue: 'allergen_not_string',
      unknownValues: [],
    });
  });

  it('normalizes user profile allergens and rejects invalid inputs', () => {
    expect(normalizeProfileAllergens(['peanuts', 'nuts', 'milk'])).toEqual([
      'dairy',
      'peanut',
      'tree_nut',
    ]);
    expectDomainError(() => normalizeProfileAllergens(['mystery']), 'INVALID_ALLERGEN');
    expectDomainError(
      () => normalizeProfileAllergens('peanut' as unknown as string[]),
      'INVALID_ALLERGEN',
    );
  });

  it('normalizes diets and dish veg types', () => {
    expect(normalizeDiet(' VEG ')).toBe('VEG');
    expect(normalizeDiet('jain')).toBe('JAIN');
    expect(normalizeDiet('eggetarian')).toBe('EGGETARIAN');
    expect(normalizeDiet('nonveg')).toBe('NONVEG');
    expectDomainError(() => normalizeDiet('vegan'), 'INVALID_ARGUMENT');

    expect(normalizeVegType('veg')).toBe('VEG');
    expect(normalizeVegType('EGG')).toBe('EGG');
    expect(normalizeVegType('nonveg')).toBe('NONVEG');
    expectDomainError(() => normalizeVegType('vegan'), 'INVALID_ARGUMENT');
  });
});

describe('diet and allergen policies', () => {
  it('enforces restaurant open and profile city rules', () => {
    expect(() => assertRestaurantOpen({ id: 'R001', isOpen: true })).not.toThrow();
    expectDomainError(
      () => assertRestaurantOpen({ id: 'R001', isOpen: false }),
      'RESTAURANT_CLOSED',
    );
    expect(() => assertCityMatch('Delhi', 'Delhi')).not.toThrow();
    expect(() => assertCityMatch('Delhi')).not.toThrow();
    expectDomainError(() => assertCityMatch('Delhi', 'Mumbai'), 'CITY_MISMATCH');
  });

  it('applies the documented diet matrix', () => {
    expect(dietAllowsDish('VEG', { vegType: 'VEG', jainFriendly: false })).toBe(true);
    expect(dietAllowsDish('VEG', { vegType: 'EGG', jainFriendly: false })).toBe(false);
    expect(dietAllowsDish('VEG', { vegType: 'NONVEG', jainFriendly: false })).toBe(false);

    expect(dietAllowsDish('JAIN', { vegType: 'VEG', jainFriendly: true })).toBe(true);
    expect(dietAllowsDish('JAIN', { vegType: 'VEG', jainFriendly: false })).toBe(false);
    expect(dietAllowsDish('JAIN', { vegType: 'EGG', jainFriendly: true })).toBe(false);
    expect(dietAllowsDish('JAIN', { vegType: 'NONVEG', jainFriendly: true })).toBe(false);

    expect(dietAllowsDish('EGGETARIAN', { vegType: 'VEG', jainFriendly: false })).toBe(true);
    expect(dietAllowsDish('EGGETARIAN', { vegType: 'EGG', jainFriendly: false })).toBe(true);
    expect(dietAllowsDish('EGGETARIAN', { vegType: 'NONVEG', jainFriendly: false })).toBe(false);

    expect(dietAllowsDish('NONVEG', { vegType: 'VEG', jainFriendly: false })).toBe(true);
    expect(dietAllowsDish('NONVEG', { vegType: 'EGG', jainFriendly: false })).toBe(true);
    expect(dietAllowsDish('NONVEG', { vegType: 'NONVEG', jainFriendly: false })).toBe(true);
  });

  it('blocks diet-incompatible dishes with DIET_BLOCKED', () => {
    const eggDish = {
      id: 'D0002',
      vegType: 'EGG' as const,
      jainFriendly: false,
      allergenDataStatus: 'KNOWN' as const,
      allergens: [],
    };
    expectDomainError(() => assertDishAllowedForDiet('VEG', eggDish), 'DIET_BLOCKED');
    expect(() => assertDishAllowedForDiet('EGGETARIAN', eggDish)).not.toThrow();
    expectDomainError(
      () =>
        assertDishAllowedForDiet('JAIN', {
          ...eggDish,
          vegType: 'VEG',
          jainFriendly: false,
        }),
      'DIET_BLOCKED',
    );
  });

  it('blocks only declared allergen matches and fails closed on UNKNOWN metadata', () => {
    const knownPeanut = {
      id: 'D0003',
      vegType: 'VEG' as const,
      jainFriendly: true,
      allergenDataStatus: 'KNOWN' as const,
      allergens: ['peanut'] as const,
    };
    const unknown = {
      id: 'D0004',
      vegType: 'VEG' as const,
      jainFriendly: true,
      allergenDataStatus: 'UNKNOWN' as const,
      allergens: [] as const,
    };

    expect(() => assertDishAllowedForAllergens([], unknown)).not.toThrow();
    expect(() => assertDishAllowedForAllergens([], knownPeanut)).not.toThrow();
    expectDomainError(
      () => assertDishAllowedForAllergens(['peanut'], unknown),
      'ALLERGEN_DATA_UNKNOWN',
    );
    expectDomainError(
      () => assertDishAllowedForAllergens(['peanut'], knownPeanut),
      'ALLERGEN_BLOCKED',
    );
    expect(() => assertDishAllowedForAllergens(['dairy'], knownPeanut)).not.toThrow();
  });

  it('combines diet and allergen checks into profile-level helpers', () => {
    const dish = {
      id: 'D0005',
      vegType: 'VEG' as const,
      jainFriendly: true,
      allergenDataStatus: 'KNOWN' as const,
      allergens: ['dairy'] as const,
    };
    expect(isDishAllowedForProfile({ diet: 'VEG', allergens: ['peanut'] }, dish)).toBe(true);
    expect(isDishAllowedForProfile({ diet: 'VEG', allergens: ['dairy'] }, dish)).toBe(false);
    expect(
      isDishAllowedForProfile(
        { diet: 'VEG', allergens: ['peanut'] },
        { ...dish, allergenDataStatus: 'UNKNOWN' },
      ),
    ).toBe(false);
    expect(
      isDishAllowedForProfile(
        { diet: 'VEG', allergens: [] },
        { ...dish, allergenDataStatus: 'UNKNOWN' },
      ),
    ).toBe(true);
    expect(() =>
      assertDishAllowedForProfile({ diet: 'VEG', allergens: ['dairy'] }, dish),
    ).toThrowError(DomainError);
  });
});
