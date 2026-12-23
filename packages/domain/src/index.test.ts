import { describe, expect, it } from 'vitest';
import { DomainError, ERROR_CODES } from './index.js';

describe('domain error contract', () => {
  it('serializes stable machine-readable codes and details', () => {
    const error = new DomainError('ALLERGEN_BLOCKED', 'Dish contains a declared allergen.', {
      dishId: 'D0003',
      allergens: ['peanut'],
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('DomainError');
    expect(error.toJSON()).toEqual({
      code: 'ALLERGEN_BLOCKED',
      message: 'Dish contains a declared allergen.',
      details: { dishId: 'D0003', allergens: ['peanut'] },
    });
  });

  it('keeps the documented error codes unique', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(ERROR_CODES).toContain('CONFIRMATION_REQUIRED');
    expect(ERROR_CODES).toContain('ORDER_NOT_CANCELLABLE');
  });
});
