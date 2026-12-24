import { randomUUID } from 'node:crypto';
import type { ProfileDiet, CanonicalAllergen } from '@twiggy/domain';
import type { Allergen, Diet, Prisma, PrismaClient } from '@twiggy/db';

const ALLERGEN_TO_DB: Readonly<Record<CanonicalAllergen, Allergen>> = {
  dairy: 'DAIRY',
  egg: 'EGG',
  gluten: 'GLUTEN',
  peanut: 'PEANUT',
  shellfish: 'SHELLFISH',
  soy: 'SOY',
  tree_nut: 'TREE_NUT',
};

const DIET_TO_DB: Readonly<Record<ProfileDiet, Diet>> = {
  VEG: 'VEG',
  JAIN: 'JAIN',
  EGGETARIAN: 'EGGETARIAN',
  NONVEG: 'NONVEG',
};

export interface NewUserProfile {
  email: string;
  passwordHash: string | null;
  isEvalUser: boolean;
  name: string;
  diet: ProfileDiet;
  allergens: readonly CanonicalAllergen[];
  cityName: string;
  defaultBudgetPaise: number;
}

export async function createUserWithProfile(
  prisma: PrismaClient,
  input: NewUserProfile,
): Promise<{ id: string }> {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        id: randomUUID(),
        email: input.email,
        passwordHash: input.passwordHash,
        isEvalUser: input.isEvalUser,
      },
      select: { id: true },
    });
    await tx.userProfile.create({
      data: {
        userId: user.id,
        name: input.name,
        diet: DIET_TO_DB[input.diet],
        allergens: input.allergens.map((allergen) => ALLERGEN_TO_DB[allergen]),
        cityName: input.cityName,
        defaultBudgetPaise: input.defaultBudgetPaise,
      },
    });
    return user;
  });
}

export async function invalidatePendingConfirmations(
  tx: Prisma.TransactionClient,
  userId: string,
  now = new Date(),
): Promise<void> {
  await tx.orderConfirmation.updateMany({
    where: { userId, status: 'PENDING' },
    data: { status: 'INVALIDATED', invalidatedAt: now },
  });
}

export async function bumpProfileVersion(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await tx.userProfile.update({
    where: { userId },
    data: { version: { increment: 1 } },
  });
  await invalidatePendingConfirmations(tx, userId);
}
