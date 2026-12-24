import { describe, expect, it } from 'vitest';
import {
  ALLOWED_ORDER_TRANSITIONS,
  CANCELLABLE_ORDER_STATUSES,
  DomainError,
  ORDER_STATUSES,
  advanceSimulation,
  assertOrderCancellable,
  assertValidOrderTransition,
  createSimulationPlan,
  isValidOrderTransition,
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

describe('order lifecycle state machine', () => {
  it('allows only the documented transitions', () => {
    expect(ORDER_STATUSES).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
    ]);
    expect(ALLOWED_ORDER_TRANSITIONS).toEqual({
      PLACED: ['ACCEPTED', 'CANCELLED'],
      ACCEPTED: ['PREPARING', 'CANCELLED'],
      PREPARING: ['OUT_FOR_DELIVERY'],
      OUT_FOR_DELIVERY: ['DELIVERED'],
      DELIVERED: [],
      CANCELLED: [],
    });
    expect(CANCELLABLE_ORDER_STATUSES).toEqual(['PLACED', 'ACCEPTED']);

    expect(isValidOrderTransition('PLACED', 'ACCEPTED')).toBe(true);
    expect(isValidOrderTransition('PLACED', 'CANCELLED')).toBe(true);
    expect(isValidOrderTransition('ACCEPTED', 'PREPARING')).toBe(true);
    expect(isValidOrderTransition('ACCEPTED', 'CANCELLED')).toBe(true);
    expect(isValidOrderTransition('PREPARING', 'OUT_FOR_DELIVERY')).toBe(true);
    expect(isValidOrderTransition('OUT_FOR_DELIVERY', 'DELIVERED')).toBe(true);

    expect(isValidOrderTransition('PLACED', 'PREPARING')).toBe(false);
    expect(isValidOrderTransition('PLACED', 'DELIVERED')).toBe(false);
    expect(isValidOrderTransition('PREPARING', 'CANCELLED')).toBe(false);
    expect(isValidOrderTransition('OUT_FOR_DELIVERY', 'CANCELLED')).toBe(false);
    expect(isValidOrderTransition('DELIVERED', 'CANCELLED')).toBe(false);
    expect(isValidOrderTransition('CANCELLED', 'PLACED')).toBe(false);
    expect(() => assertValidOrderTransition('PLACED', 'ACCEPTED')).not.toThrow();
    expectDomainError(
      () => assertValidOrderTransition('DELIVERED', 'CANCELLED'),
      'INVALID_ARGUMENT',
    );
  });

  it('only allows cancellation in PLACED or ACCEPTED', () => {
    expect(() => assertOrderCancellable('PLACED')).not.toThrow();
    expect(() => assertOrderCancellable('ACCEPTED')).not.toThrow();
    for (const status of ['PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const) {
      expectDomainError(() => assertOrderCancellable(status), 'ORDER_NOT_CANCELLABLE');
    }
  });
});

describe('deterministic order simulator', () => {
  const t0 = new Date('2026-12-23T12:00:00.000Z');

  it('freezes a minimum-safe plan and derives all deadlines from placement', () => {
    const minimum = createSimulationPlan(t0, 0, 0);
    expect(minimum).toEqual({
      placedAt: t0,
      prepMinutes: 2,
      travelMinutes: 1,
      acceptedAt: new Date(t0.getTime() + 60_000),
      preparingAt: new Date(t0.getTime() + 120_000),
      outForDeliveryAt: new Date(t0.getTime() + 120_000),
      deliveredAt: new Date(t0.getTime() + 180_000),
    });

    const normal = createSimulationPlan(t0, 25, 33);
    expect(normal.acceptedAt).toEqual(new Date(t0.getTime() + 1 * 60_000));
    expect(normal.preparingAt).toEqual(new Date(t0.getTime() + 2 * 60_000));
    expect(normal.outForDeliveryAt).toEqual(new Date(t0.getTime() + 25 * 60_000));
    expect(normal.deliveredAt).toEqual(new Date(t0.getTime() + 58 * 60_000));

    const shortPrepLongTravel = createSimulationPlan(t0, 10, 20);
    expect(shortPrepLongTravel.outForDeliveryAt).toEqual(new Date(t0.getTime() + 10 * 60_000));
    expect(shortPrepLongTravel.deliveredAt).toEqual(new Date(t0.getTime() + 30 * 60_000));

    expectDomainError(() => createSimulationPlan(new Date(Number.NaN), 10, 10), 'INVALID_ARGUMENT');
    expectDomainError(() => createSimulationPlan(t0, -1, 10), 'INVALID_ARGUMENT');
    expectDomainError(() => createSimulationPlan(t0, 10, 1.5), 'INVALID_ARGUMENT');
  });

  it('advances idempotently to every transition due at the tick time', () => {
    const plan = createSimulationPlan(t0, 25, 33);
    expect(advanceSimulation('PLACED', plan, new Date(t0.getTime() + 59_000))).toEqual({
      status: 'PLACED',
      events: [],
    });

    const first = advanceSimulation('PLACED', plan, new Date(t0.getTime() + 60_000));
    expect(first.status).toBe('ACCEPTED');
    expect(first.events).toEqual([
      {
        fromStatus: 'PLACED',
        toStatus: 'ACCEPTED',
        occurredAt: plan.acceptedAt,
        actor: 'SIMULATOR',
      },
    ]);

    const jump = advanceSimulation('PLACED', plan, new Date(t0.getTime() + 90 * 60_000));
    expect(jump.status).toBe('DELIVERED');
    expect(jump.events.map((event) => [event.fromStatus, event.toStatus])).toEqual([
      ['PLACED', 'ACCEPTED'],
      ['ACCEPTED', 'PREPARING'],
      ['PREPARING', 'OUT_FOR_DELIVERY'],
      ['OUT_FOR_DELIVERY', 'DELIVERED'],
    ]);
    expect(jump.events.map((event) => event.occurredAt)).toEqual([
      plan.acceptedAt,
      plan.preparingAt,
      plan.outForDeliveryAt,
      plan.deliveredAt,
    ]);
    expect(jump.events.every((event) => event.actor === 'SIMULATOR')).toBe(true);

    const alreadyDelivered = advanceSimulation(
      'DELIVERED',
      plan,
      new Date(t0.getTime() + 90 * 60_000),
    );
    expect(alreadyDelivered).toEqual({ status: 'DELIVERED', events: [] });
    const cancelled = advanceSimulation('CANCELLED', plan, new Date(t0.getTime() + 90 * 60_000));
    expect(cancelled).toEqual({ status: 'CANCELLED', events: [] });

    const fromAccepted = advanceSimulation('ACCEPTED', plan, new Date(t0.getTime() + 90 * 60_000));
    expect(fromAccepted.events.map((event) => event.toStatus)).toEqual([
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);

    const partial = advanceSimulation('ACCEPTED', plan, new Date(t0.getTime() + 2 * 60_000));
    expect(partial.status).toBe('PREPARING');
    expect(partial.events).toHaveLength(1);

    expectDomainError(
      () => advanceSimulation('PLACED', plan, new Date(Number.NaN)),
      'INVALID_ARGUMENT',
    );
  });
});
