import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config as loadDotenv } from 'dotenv';
import type { CanonicalAllergen, ProfileDiet } from '@twiggy/domain';
import { createPrismaClient, type PrismaClient } from '../client.js';
import type { Allergen, Prisma } from '../generated/prisma/client.js';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../../../.env'), quiet: true });

const ALLERGEN_TO_PRISMA: Readonly<Record<CanonicalAllergen, Allergen>> = {
  dairy: 'DAIRY',
  egg: 'EGG',
  gluten: 'GLUTEN',
  peanut: 'PEANUT',
  shellfish: 'SHELLFISH',
  soy: 'SOY',
  tree_nut: 'TREE_NUT',
};

export function createTestPrismaClient(): PrismaClient {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('TEST_DATABASE_URL must be set for PostgreSQL integration tests.');
  }
  return createPrismaClient(databaseUrl);
}

export async function resetAllTestData(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "tool_invocations",
      "conversation_messages",
      "conversations",
      "order_status_events",
      "order_simulations",
      "order_items",
      "orders",
      "order_confirmations",
      "cart_items",
      "carts",
      "addresses",
      "sessions",
      "api_tokens",
      "user_profiles",
      "users",
      "dish_allergens",
      "dishes",
      "restaurants",
      "cities",
      "catalogue_imports"
    RESTART IDENTITY CASCADE
  `);
}

export async function resetCommerceTestData(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "tool_invocations",
      "conversation_messages",
      "conversations",
      "order_status_events",
      "order_simulations",
      "order_items",
      "orders",
      "order_confirmations",
      "cart_items",
      "carts",
      "addresses",
      "sessions",
      "api_tokens",
      "user_profiles",
      "users"
    RESTART IDENTITY CASCADE
  `);
}

export interface TestAddressOptions {
  label?: string;
  line1?: string;
  line2?: string | null;
  cityName?: string;
  pincode?: string;
  lat?: number | null;
  lng?: number | null;
  isDefault?: boolean;
}

export interface TestUserOptions {
  id?: string;
  email?: string;
  name?: string;
  role?: 'USER' | 'ADMIN';
  isEvalUser?: boolean;
  diet?: ProfileDiet;
  allergens?: readonly CanonicalAllergen[];
  defaultBudgetPaise?: number;
  maxSpiceLevel?: number | null;
  cityName?: string;
  address?: TestAddressOptions | null;
}

export async function createTestUser(
  prisma: PrismaClient,
  options: TestUserOptions = {},
): Promise<{ userId: string; email: string }> {
  const userId = options.id ?? randomUUID();
  const email = options.email ?? `user-${userId}@example.test`;
  const cityName = options.cityName ?? 'Bengaluru';

  await prisma.user.create({
    data: {
      id: userId,
      email,
      role: options.role ?? 'USER',
      isEvalUser: options.isEvalUser ?? false,
    },
  });

  const profileData: Prisma.UserProfileUncheckedCreateInput = {
    userId,
    name: options.name ?? `Test User ${userId.slice(0, 8)}`,
    diet: options.diet ?? 'VEG',
    allergens: (options.allergens ?? []).map((allergen) => ALLERGEN_TO_PRISMA[allergen]),
    defaultBudgetPaise: options.defaultBudgetPaise ?? 500_000,
    maxSpiceLevel: options.maxSpiceLevel ?? null,
    cityName,
  };
  await prisma.userProfile.create({ data: profileData });

  if (options.address !== null && options.address !== undefined) {
    await prisma.address.create({
      data: {
        id: randomUUID(),
        userId,
        label: options.address.label ?? 'Home',
        line1: options.address.line1 ?? '1 Synthetic Street',
        line2: options.address.line2 ?? null,
        cityName: options.address.cityName ?? cityName,
        pincode: options.address.pincode ?? '560001',
        lat: options.address.lat ?? null,
        lng: options.address.lng ?? null,
        isDefault: options.address.isDefault ?? true,
      },
    });
  }

  return { userId, email };
}
