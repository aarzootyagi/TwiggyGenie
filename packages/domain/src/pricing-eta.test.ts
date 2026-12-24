import { describe, expect, it } from 'vitest';
import {
  DomainError,
  assertPositiveBudget,
  assertWithinBudget,
  assertWithinEta,
  calculatePricing,
  computeEtaMinutes,
  computeTravelMinutes,
  effectiveBudgetCap,
  haversineKm,
} from './index.js';

function expectDomainError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DomainError);
  expect((caught as DomainError).code).toBe(code);
}

describe('pricing and budget policies', () => {
  it('calculates integer paise subtotals, modeled fees, taxes, and totals', () => {
    expect(calculatePricing([])).toEqual({
      lineTotalsPaise: [],
      subtotalPaise: 0,
      feePaise: 0,
      taxPaise: 0,
      totalPaise: 0,
    });

    expect(
      calculatePricing(
        [
          { unitPricePaise: 12500, quantity: 2 },
          { unitPricePaise: 9900, quantity: 1 },
        ],
        { feePaise: 1500, taxPaise: 700 },
      ),
    ).toEqual({
      lineTotalsPaise: [25000, 9900],
      subtotalPaise: 34900,
      feePaise: 1500,
      taxPaise: 700,
      totalPaise: 37100,
    });
  });

  it('rejects invalid prices, quantities, fees, and taxes', () => {
    expectDomainError(
      () => calculatePricing([{ unitPricePaise: -1, quantity: 1 }]),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () => calculatePricing([{ unitPricePaise: 100, quantity: 0 }]),
      'INVALID_ARGUMENT',
    );
    expectDomainError(
      () => calculatePricing([{ unitPricePaise: 100, quantity: 21 }]),
      'INVALID_ARGUMENT',
    );
    expectDomainError(() => calculatePricing([], { feePaise: -1 }), 'INVALID_ARGUMENT');
    expectDomainError(() => calculatePricing([], { taxPaise: 1.5 }), 'INVALID_ARGUMENT');
  });

  it('combines profile and cart budget caps so request limits only tighten', () => {
    expect(effectiveBudgetCap(50000)).toBe(50000);
    expect(effectiveBudgetCap(50000, null)).toBe(50000);
    expect(effectiveBudgetCap(50000, 40000)).toBe(40000);
    expect(effectiveBudgetCap(50000, 80000)).toBe(50000);

    expect(() => assertWithinBudget(50000, 50000)).not.toThrow();
    expect(() => assertWithinBudget(40000, 50000, 45000)).not.toThrow();
    expectDomainError(() => assertWithinBudget(50001, 50000), 'BUDGET_EXCEEDED');
    expectDomainError(() => assertWithinBudget(45001, 50000, 45000), 'BUDGET_EXCEEDED');
    expectDomainError(() => assertPositiveBudget(0, 'profileBudgetPaise'), 'INVALID_ARGUMENT');
  });

  it('enforces budget against total including modeled fees and taxes', () => {
    const pricing = calculatePricing([{ unitPricePaise: 20000, quantity: 1 }], {
      feePaise: 1200,
      taxPaise: 300,
    });
    expect(pricing.totalPaise).toBe(21500);
    expect(() => assertWithinBudget(pricing.totalPaise, 21500)).not.toThrow();
    expectDomainError(() => assertWithinBudget(pricing.totalPaise, 21499), 'BUDGET_EXCEEDED');
  });
});

describe('ETA calculation', () => {
  it('computes great-circle distance and rejects invalid coordinates', () => {
    const distance = haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
    expect(distance).toBeGreaterThan(111);
    expect(distance).toBeLessThan(112);
    expect(haversineKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })).toBe(0);
    expectDomainError(
      () => haversineKm({ lat: 91, lng: 0 }, { lat: 0, lng: 0 }),
      'INVALID_ARGUMENT',
    );
  });

  it('uses prep maximum plus ceiling-rounded road travel with a one-minute minimum', () => {
    const restaurant = { lat: 12.9716, lng: 77.5946 };
    expect(computeTravelMinutes(restaurant, restaurant)).toBe(1);

    const destination = { lat: 12.9352, lng: 77.6245 };
    const distanceKm = haversineKm(restaurant, destination);
    const expectedTravel = Math.max(1, Math.ceil((distanceKm * 1.25 * 60) / 20));
    expect(computeTravelMinutes(restaurant, destination)).toBe(expectedTravel);

    const eta = computeEtaMinutes(restaurant, destination, [10, 25, 15]);
    expect(eta.prepMinutes).toBe(25);
    expect(eta.travelMinutes).toBe(expectedTravel);
    expect(eta.etaMinutes).toBe(25 + expectedTravel);
  });

  it('rejects empty prep lists and invalid prep/ETA limits', () => {
    expectDomainError(
      () => computeEtaMinutes({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }, []),
      'CART_EMPTY',
    );
    expectDomainError(
      () => computeEtaMinutes({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }, [0]),
      'INVALID_ARGUMENT',
    );

    expect(() => assertWithinEta(20, null)).not.toThrow();
    expect(() => assertWithinEta(20, 20)).not.toThrow();
    expectDomainError(() => assertWithinEta(21, 20), 'ETA_EXCEEDED');
    expectDomainError(() => assertWithinEta(21, 0), 'INVALID_ARGUMENT');
    expectDomainError(() => assertWithinEta(0, 20), 'INVALID_ARGUMENT');
  });
});
