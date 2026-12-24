import { DomainError } from './domain-error.js';

export const CANONICAL_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

export type CanonicalAllergen = (typeof CANONICAL_ALLERGENS)[number];
export type AllergenDataStatus = 'KNOWN' | 'UNKNOWN';
export type ProfileDiet = 'VEG' | 'JAIN' | 'EGGETARIAN' | 'NONVEG';
export type DishVegType = 'VEG' | 'EGG' | 'NONVEG';

const ALLERGEN_ALIASES: ReadonlyArray<readonly [string, readonly CanonicalAllergen[]]> = [
  ['peanut', ['peanut']],
  ['peanuts', ['peanut']],
  ['groundnut', ['peanut']],
  ['groundnuts', ['peanut']],
  ['tree_nut', ['tree_nut']],
  ['tree nut', ['tree_nut']],
  ['tree nuts', ['tree_nut']],
  ['almond', ['tree_nut']],
  ['almonds', ['tree_nut']],
  ['cashew', ['tree_nut']],
  ['cashews', ['tree_nut']],
  ['pistachio', ['tree_nut']],
  ['pistachios', ['tree_nut']],
  ['walnut', ['tree_nut']],
  ['walnuts', ['tree_nut']],
  ['dairy', ['dairy']],
  ['milk', ['dairy']],
  ['milk products', ['dairy']],
  ['egg', ['egg']],
  ['eggs', ['egg']],
  ['gluten', ['gluten']],
  ['wheat', ['gluten']],
  ['soy', ['soy']],
  ['soya', ['soy']],
  ['soybean', ['soy']],
  ['soybeans', ['soy']],
  ['shellfish', ['shellfish']],
  ['prawn', ['shellfish']],
  ['prawns', ['shellfish']],
  ['shrimp', ['shellfish']],
  ['crab', ['shellfish']],
  ['lobster', ['shellfish']],
  ['nuts', ['peanut', 'tree_nut']],
];

const ALLERGEN_ALIAS_MAP = new Map<string, readonly CanonicalAllergen[]>();

function aliasKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

for (const [alias, canonical] of ALLERGEN_ALIASES) {
  ALLERGEN_ALIAS_MAP.set(aliasKey(alias), canonical);
}

export function canonicalizeAllergenToken(input: string): readonly CanonicalAllergen[] | null {
  if (typeof input !== 'string') {
    return null;
  }

  const key = aliasKey(input);
  if (key === '') {
    return null;
  }

  return ALLERGEN_ALIAS_MAP.get(key) ?? null;
}

export interface AllergenNormalization {
  canonical: CanonicalAllergen[];
  status: AllergenDataStatus;
  issue:
    | 'missing_allergens'
    | 'allergens_not_array'
    | 'allergen_not_string'
    | 'unrecognized_allergen'
    | null;
  unknownValues: string[];
}

/**
 * Normalises source allergen metadata conservatively. Unrecognised or malformed
 * metadata becomes UNKNOWN (never silently treated as safe), while still
 * retaining any canonical tokens that were recognised.
 */
export function normalizeAllergenList(raw: unknown): AllergenNormalization {
  if (raw === undefined || raw === null) {
    return {
      canonical: [],
      status: 'UNKNOWN',
      issue: 'missing_allergens',
      unknownValues: [],
    };
  }

  if (!Array.isArray(raw)) {
    return {
      canonical: [],
      status: 'UNKNOWN',
      issue: 'allergens_not_array',
      unknownValues: [],
    };
  }

  const canonicalSet = new Set<CanonicalAllergen>();
  const unknownValues: string[] = [];
  let issue: AllergenNormalization['issue'] = null;

  for (const item of raw) {
    if (typeof item !== 'string') {
      issue ??= 'allergen_not_string';
      continue;
    }

    const tokens = canonicalizeAllergenToken(item);
    if (tokens === null) {
      issue ??= 'unrecognized_allergen';
      unknownValues.push(item);
      continue;
    }

    for (const token of tokens) {
      canonicalSet.add(token);
    }
  }

  return {
    canonical: CANONICAL_ALLERGENS.filter((allergen) => canonicalSet.has(allergen)),
    status: issue === null ? 'KNOWN' : 'UNKNOWN',
    issue,
    unknownValues,
  };
}

export function normalizeProfileAllergens(input: readonly string[]): CanonicalAllergen[] {
  if (!Array.isArray(input)) {
    throw new DomainError('INVALID_ALLERGEN', 'Allergens must be a list of allergen names.');
  }

  const canonicalSet = new Set<CanonicalAllergen>();
  for (const value of input) {
    if (typeof value !== 'string') {
      throw new DomainError('INVALID_ALLERGEN', 'Allergen names must be strings.');
    }

    const tokens = canonicalizeAllergenToken(value);
    if (tokens === null) {
      throw new DomainError('INVALID_ALLERGEN', `Unknown allergen: ${value}`, {
        allergen: value,
      });
    }

    for (const token of tokens) {
      canonicalSet.add(token);
    }
  }

  return CANONICAL_ALLERGENS.filter((allergen) => canonicalSet.has(allergen));
}

export function normalizeDiet(value: string): ProfileDiet {
  switch (value.trim().toLowerCase()) {
    case 'veg':
      return 'VEG';
    case 'jain':
      return 'JAIN';
    case 'eggetarian':
      return 'EGGETARIAN';
    case 'nonveg':
      return 'NONVEG';
    default:
      throw new DomainError('INVALID_ARGUMENT', 'Unsupported diet.', { diet: value });
  }
}

export function normalizeVegType(value: string): DishVegType {
  switch (value.trim().toLowerCase()) {
    case 'veg':
      return 'VEG';
    case 'egg':
      return 'EGG';
    case 'nonveg':
      return 'NONVEG';
    default:
      throw new DomainError('INVALID_ARGUMENT', 'Unsupported dietary category.', {
        vegType: value,
      });
  }
}

export function dietAllowsDish(
  diet: ProfileDiet,
  dish: { vegType: DishVegType; jainFriendly: boolean },
): boolean {
  switch (diet) {
    case 'VEG':
      return dish.vegType === 'VEG';
    case 'JAIN':
      return dish.vegType === 'VEG' && dish.jainFriendly;
    case 'EGGETARIAN':
      return dish.vegType === 'VEG' || dish.vegType === 'EGG';
    case 'NONVEG':
      return true;
  }
}
