import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from './client.js';
import { createTestPrismaClient, createTestUser, resetAllTestData } from './testing/database.js';
import { seedDemoCatalogue } from './demo-catalogue.js';

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestPrismaClient();
});

beforeEach(async () => {
  await resetAllTestData(prisma);
});

afterAll(async () => {
  await resetAllTestData(prisma);
  await prisma.$disconnect();
});

async function createBengaluruCity() {
  return prisma.city.create({
    data: {
      name: 'Bengaluru',
      centroidLat: '12.968013',
      centroidLng: '77.587095',
      timezone: 'Asia/Kolkata',
    },
  });
}

describe('demo catalogue seed', () => {
  it('is idempotent and preserves existing city, catalogue, and user records', async () => {
    await createBengaluruCity();
    await prisma.restaurant.create({
      data: {
        id: 'R700',
        name: 'Existing unrelated restaurant',
        cityName: 'Bengaluru',
        cuisine: 'SOUTH_INDIAN',
        description: 'Existing catalogue data that the demo seed must preserve.',
        lat: '12.970000',
        lng: '77.590000',
        rating: '4.0',
        openHoursRaw: '10:00-22:00',
        openMinutes: 600,
        closeMinutes: 1320,
        isOpen: true,
        priceBand: 2,
      },
    });
    await prisma.dish.create({
      data: {
        id: 'D7000',
        restaurantId: 'R700',
        name: 'Existing unrelated dish',
        vegType: 'VEG',
        jainFriendly: true,
        spiceLevel: 1,
        allergenDataStatus: 'KNOWN',
        sourceAllergensRaw: [],
        pricePaise: 14500,
        prepMinutes: 16,
        rating: '4.1',
      },
    });
    const user = await createTestUser(prisma, { email: 'demo-seed-preserve@example.test' });

    const cityBefore = await prisma.city.findUniqueOrThrow({ where: { name: 'Bengaluru' } });
    const restaurantBefore = await prisma.restaurant.findUniqueOrThrow({ where: { id: 'R700' } });
    const dishBefore = await prisma.dish.findUniqueOrThrow({ where: { id: 'D7000' } });
    const userBefore = await prisma.user.findUniqueOrThrow({
      where: { id: user.userId },
      include: { profile: true, addresses: true },
    });

    const first = await seedDemoCatalogue(prisma);
    const second = await seedDemoCatalogue(prisma);

    expect(first).toEqual({
      restaurantsCreated: 3,
      dishesCreated: 12,
      allergenLinksCreated: 11,
    });
    expect(second).toEqual({
      restaurantsCreated: 0,
      dishesCreated: 0,
      allergenLinksCreated: 0,
    });
    expect(await prisma.city.count()).toBe(1);
    expect(await prisma.restaurant.count()).toBe(4);
    expect(await prisma.dish.count()).toBe(13);
    expect(await prisma.restaurant.count({ where: { cityName: 'Bengaluru' } })).toBe(4);
    expect(
      await prisma.dish.count({
        where: { restaurantId: { in: ['R901', 'R902', 'R903'] }, vegType: 'VEG' },
      }),
    ).toBe(12);
    expect(await prisma.dishAllergen.count()).toBe(11);

    expect(await prisma.city.findUniqueOrThrow({ where: { name: 'Bengaluru' } })).toEqual(
      cityBefore,
    );
    expect(await prisma.restaurant.findUniqueOrThrow({ where: { id: 'R700' } })).toEqual(
      restaurantBefore,
    );
    expect(await prisma.dish.findUniqueOrThrow({ where: { id: 'D7000' } })).toEqual(dishBefore);
    expect(
      await prisma.user.findUniqueOrThrow({
        where: { id: user.userId },
        include: { profile: true, addresses: true },
      }),
    ).toEqual(userBefore);
  });

  it('fails without overwriting a reserved-ID collision', async () => {
    await createBengaluruCity();
    await prisma.restaurant.create({
      data: {
        id: 'R901',
        name: 'Existing non-demo restaurant',
        cityName: 'Bengaluru',
        cuisine: 'SOUTH_INDIAN',
        description: 'Must not be overwritten.',
        lat: '12.970000',
        lng: '77.590000',
        rating: '4.0',
        openHoursRaw: '10:00-22:00',
        openMinutes: 600,
        closeMinutes: 1320,
        isOpen: true,
        priceBand: 2,
      },
    });

    await expect(seedDemoCatalogue(prisma)).rejects.toThrow(
      'Demo seed ID conflict for restaurant R901; no rows were updated.',
    );
    expect(await prisma.restaurant.count()).toBe(1);
    expect(await prisma.dish.count()).toBe(0);
    expect((await prisma.restaurant.findUniqueOrThrow({ where: { id: 'R901' } })).name).toBe(
      'Existing non-demo restaurant',
    );
  });

  it('requires rather than creates the Bengaluru city row', async () => {
    await expect(seedDemoCatalogue(prisma)).rejects.toThrow(
      'Demo catalogue seed requires the existing Bengaluru city row.',
    );
    expect(await prisma.city.count()).toBe(0);
    expect(await prisma.restaurant.count()).toBe(0);
    expect(await prisma.dish.count()).toBe(0);
  });
});
