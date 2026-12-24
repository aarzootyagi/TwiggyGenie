import type { CatalogueRepository, CatalogueRestaurant, CitySummary } from '@twiggy/domain';
import type { PrismaClient } from '../generated/prisma/client.js';
import { mapCityRow, mapRestaurantRow } from './mappings.js';

export class PostgresCatalogueRepository implements CatalogueRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listCities(): Promise<CitySummary[]> {
    const rows = await this.prisma.city.findMany({ orderBy: { name: 'asc' } });
    return rows.map(mapCityRow);
  }

  async getCity(name: string): Promise<CitySummary | null> {
    const row = await this.prisma.city.findUnique({ where: { name } });
    return row === null ? null : mapCityRow(row);
  }

  async listRestaurantsForCity(cityName: string): Promise<CatalogueRestaurant[]> {
    const rows = await this.prisma.restaurant.findMany({
      where: { cityName },
      orderBy: { id: 'asc' },
      include: { dishes: { include: { allergens: true }, orderBy: { id: 'asc' } } },
    });
    return rows.map(mapRestaurantRow);
  }

  async getRestaurant(restaurantId: string): Promise<CatalogueRestaurant | null> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      include: { dishes: { include: { allergens: true }, orderBy: { id: 'asc' } } },
    });
    return row === null ? null : mapRestaurantRow(row);
  }
}
