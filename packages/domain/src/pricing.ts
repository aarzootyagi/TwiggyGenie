import { DomainError } from './domain-error.js';

export interface PricedLineInput {
  unitPricePaise: number;
  quantity: number;
}

export interface PricingOptions {
  feePaise?: number;
  taxPaise?: number;
}

export interface PricingBreakdown {
  lineTotalsPaise: number[];
  subtotalPaise: number;
  feePaise: number;
  taxPaise: number;
  totalPaise: number;
}

function assertNonNegativeInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field} must be a non-negative integer.`, {
      field,
    });
  }
}

function assertQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new DomainError('INVALID_ARGUMENT', 'Quantity must be an integer between 1 and 20.', {
      field: 'quantity',
    });
  }
}

export function calculatePricing(
  lines: readonly PricedLineInput[],
  options: PricingOptions = {},
): PricingBreakdown {
  const feePaise = options.feePaise ?? 0;
  const taxPaise = options.taxPaise ?? 0;
  assertNonNegativeInteger(feePaise, 'feePaise');
  assertNonNegativeInteger(taxPaise, 'taxPaise');

  const lineTotalsPaise = lines.map((line) => {
    assertNonNegativeInteger(line.unitPricePaise, 'unitPricePaise');
    assertQuantity(line.quantity);
    return line.unitPricePaise * line.quantity;
  });

  const subtotalPaise = lineTotalsPaise.reduce((sum, total) => sum + total, 0);
  return {
    lineTotalsPaise,
    subtotalPaise,
    feePaise,
    taxPaise,
    totalPaise: subtotalPaise + feePaise + taxPaise,
  };
}

export function assertPositiveBudget(value: number, field: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field} must be a positive integer.`, { field });
  }
}

export function effectiveBudgetCap(
  profileBudgetPaise: number,
  cartBudgetLimitPaise?: number | null,
): number {
  assertPositiveBudget(profileBudgetPaise, 'profileBudgetPaise');
  if (cartBudgetLimitPaise !== undefined && cartBudgetLimitPaise !== null) {
    assertPositiveBudget(cartBudgetLimitPaise, 'cartBudgetLimitPaise');
    return Math.min(profileBudgetPaise, cartBudgetLimitPaise);
  }
  return profileBudgetPaise;
}

export function assertWithinBudget(
  totalPaise: number,
  profileBudgetPaise: number,
  cartBudgetLimitPaise?: number | null,
): void {
  assertNonNegativeInteger(totalPaise, 'totalPaise');
  const cap = effectiveBudgetCap(profileBudgetPaise, cartBudgetLimitPaise);
  if (totalPaise > cap) {
    throw new DomainError('BUDGET_EXCEEDED', 'Cart total exceeds the effective budget cap.', {
      totalPaise,
      budgetCapPaise: cap,
    });
  }
}
