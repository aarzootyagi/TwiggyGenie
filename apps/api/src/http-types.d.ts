import type { ProfileDiet } from '@twiggy/domain';

declare module 'fastify' {
  interface FastifyRequest {
    authUser: {
      id: string;
      email: string;
      isEvalUser: boolean;
      profile: {
        name: string;
        diet: ProfileDiet;
        allergens: string[];
        cityName: string;
        defaultBudgetPaise: number;
        maxSpiceLevel: number | null;
        version: number;
      };
    } | null;
  }
}
