import type { UserCommerceContext, UserCommerceRepository } from '@twiggy/domain';
import type { PrismaClient } from '../generated/prisma/client.js';
import { loadUserCommerceContext } from './commerce-helpers.js';

export class PostgresUserCommerceRepository implements UserCommerceRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getContext(userId: string): Promise<UserCommerceContext | null> {
    return loadUserCommerceContext(this.prisma, userId);
  }
}
