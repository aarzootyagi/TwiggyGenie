import { z } from 'zod';
import { normalizeProfileAllergens } from './allergens.js';

export const CITY_NAMES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'] as const;

export const CUISINE_NAMES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;

export const restaurantIdSchema = z.string().regex(/^R\d{3}$/, 'Restaurant ID must match R###');
export const dishIdSchema = z.string().regex(/^D\d{4}$/, 'Dish ID must match D####');
export const uuidSchema = z.string().uuid();
export const citySchema = z.enum(CITY_NAMES);
export const cuisineSchema = z.enum(CUISINE_NAMES);

const positiveRupeesSchema = z.number().int().positive().max(10_000_000);
const proteinSpiceSchema = z.number().int().min(0).max(5);
const etaLimitSchema = z.number().int().min(1).max(180);

const commonFilterFields = {
  query: z.string().min(1).max(100).optional(),
  ignoreBudget: z
    .boolean()
    .optional()
    .describe('For discovery only, do not apply the saved profile budget or a price ceiling.'),
  maxDishPriceRupees: positiveRupeesSchema.optional(),
  maxEtaMinutes: etaLimitSchema.optional(),
  minSpiceLevel: proteinSpiceSchema.optional(),
  maxSpiceLevel: proteinSpiceSchema.optional(),
  minRating: z.number().min(0).max(5).optional(),
};

export const searchRestaurantsInputSchema = z
  .object({
    ...commonFilterFields,
    cuisine: cuisineSchema.optional(),
    city: citySchema.optional(),
    maxBudgetRupees: positiveRupeesSchema.optional(),
    limit: z.number().int().min(1).max(20).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.minSpiceLevel !== undefined &&
      value.maxSpiceLevel !== undefined &&
      value.minSpiceLevel > value.maxSpiceLevel
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['minSpiceLevel'],
        message: 'minSpiceLevel cannot exceed maxSpiceLevel',
      });
    }
  });

export const getMenuInputSchema = z
  .object({
    ...commonFilterFields,
    restaurantId: restaurantIdSchema,
    jainFriendly: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.minSpiceLevel !== undefined &&
      value.maxSpiceLevel !== undefined &&
      value.minSpiceLevel > value.maxSpiceLevel
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['minSpiceLevel'],
        message: 'minSpiceLevel cannot exceed maxSpiceLevel',
      });
    }
  });

export const addToCartInputSchema = z
  .object({
    dishId: dishIdSchema,
    quantity: z.number().int().min(0).max(20),
    notes: z.string().max(200).optional(),
    replaceDishId: dishIdSchema.optional(),
    maxBudgetRupees: positiveRupeesSchema.optional(),
    maxEtaMinutes: etaLimitSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.replaceDishId !== undefined && value.quantity === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['quantity'],
        message: 'replaceDishId requires a positive quantity',
      });
    }
    if (value.replaceDishId !== undefined && value.replaceDishId === value.dishId) {
      ctx.addIssue({
        code: 'custom',
        path: ['replaceDishId'],
        message: 'replaceDishId must differ from dishId',
      });
    }
  });

export const viewCartInputSchema = z.object({}).strict();
export const previewOrderInputSchema = z.object({}).strict();

export const placeOrderInputSchema = z
  .object({
    confirmationId: z.string().min(16).max(512),
  })
  .strict();

export const trackOrderInputSchema = z
  .object({
    orderId: uuidSchema.optional(),
    limit: z.number().int().min(1).max(10).optional(),
  })
  .strict();

export const cancelOrderInputSchema = z
  .object({
    orderId: uuidSchema,
    reason: z.string().max(200).optional(),
  })
  .strict();

export const evalTokenRequestSchema = z
  .object({
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
    allergens: z.array(z.string().min(1).max(64)).max(20),
    city: citySchema,
    budget: positiveRupeesSchema.optional(),
  })
  .strict()
  .transform((value) => ({
    ...value,
    allergens: normalizeProfileAllergens(value.allergens),
  }));
