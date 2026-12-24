import { DomainError } from './domain-error.js';

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ALLOWED_ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export const CANCELLABLE_ORDER_STATUSES = ['PLACED', 'ACCEPTED'] as const;

export function isValidOrderTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export function assertValidOrderTransition(from: OrderStatus, to: OrderStatus): void {
  if (!isValidOrderTransition(from, to)) {
    throw new DomainError('INVALID_ARGUMENT', 'Invalid order status transition.', { from, to });
  }
}

export function assertOrderCancellable(status: OrderStatus): void {
  if (status !== 'PLACED' && status !== 'ACCEPTED') {
    throw new DomainError('ORDER_NOT_CANCELLABLE', 'Order can no longer be cancelled.', {
      status,
    });
  }
}

export interface SimulationPlan {
  placedAt: Date;
  prepMinutes: number;
  travelMinutes: number;
  acceptedAt: Date;
  preparingAt: Date;
  outForDeliveryAt: Date;
  deliveredAt: Date;
}

const MINUTE_MS = 60_000;

function assertValidDate(value: Date, field: string): void {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new DomainError('INVALID_ARGUMENT', `${field} must be a valid date.`, { field });
  }
}

export function createSimulationPlan(
  placedAt: Date,
  prepMinutes: number,
  travelMinutes: number,
): SimulationPlan {
  assertValidDate(placedAt, 'placedAt');
  if (!Number.isInteger(prepMinutes) || prepMinutes < 0) {
    throw new DomainError('INVALID_ARGUMENT', 'prepMinutes must be a non-negative integer.');
  }
  if (!Number.isInteger(travelMinutes) || travelMinutes < 0) {
    throw new DomainError('INVALID_ARGUMENT', 'travelMinutes must be a non-negative integer.');
  }

  const frozenPrep = Math.max(prepMinutes, 2);
  const frozenTravel = Math.max(travelMinutes, 1);
  const t0 = placedAt.getTime();
  const acceptedMs = t0 + 1 * MINUTE_MS;
  const preparingMs = t0 + 2 * MINUTE_MS;
  const outForDeliveryMs = t0 + Math.max(frozenPrep, 2) * MINUTE_MS;
  const deliveredMs = Math.max(
    outForDeliveryMs + 1 * MINUTE_MS,
    t0 + Math.max(frozenPrep, 2) * MINUTE_MS + frozenTravel * MINUTE_MS,
  );

  return {
    placedAt: new Date(t0),
    prepMinutes: frozenPrep,
    travelMinutes: frozenTravel,
    acceptedAt: new Date(acceptedMs),
    preparingAt: new Date(preparingMs),
    outForDeliveryAt: new Date(outForDeliveryMs),
    deliveredAt: new Date(deliveredMs),
  };
}

export interface SimulationTransitionEvent {
  fromStatus: OrderStatus;
  toStatus: OrderStatus;
  occurredAt: Date;
  actor: 'SIMULATOR';
}

export interface AdvanceSimulationResult {
  status: OrderStatus;
  events: SimulationTransitionEvent[];
}

export function advanceSimulation(
  status: OrderStatus,
  plan: SimulationPlan,
  now: Date,
): AdvanceSimulationResult {
  assertValidDate(now, 'now');
  assertValidDate(plan.acceptedAt, 'plan.acceptedAt');
  assertValidDate(plan.preparingAt, 'plan.preparingAt');
  assertValidDate(plan.outForDeliveryAt, 'plan.outForDeliveryAt');
  assertValidDate(plan.deliveredAt, 'plan.deliveredAt');

  if (status === 'CANCELLED' || status === 'DELIVERED') {
    return { status, events: [] };
  }

  const steps: ReadonlyArray<{
    from: OrderStatus;
    to: OrderStatus;
    at: Date;
  }> = [
    { from: 'PLACED', to: 'ACCEPTED', at: plan.acceptedAt },
    { from: 'ACCEPTED', to: 'PREPARING', at: plan.preparingAt },
    { from: 'PREPARING', to: 'OUT_FOR_DELIVERY', at: plan.outForDeliveryAt },
    { from: 'OUT_FOR_DELIVERY', to: 'DELIVERED', at: plan.deliveredAt },
  ];

  let current: OrderStatus = status;
  const events: SimulationTransitionEvent[] = [];
  const nowMs = now.getTime();

  for (const step of steps) {
    if (step.from === current && nowMs >= step.at.getTime()) {
      events.push({
        fromStatus: step.from,
        toStatus: step.to,
        occurredAt: new Date(step.at.getTime()),
        actor: 'SIMULATOR',
      });
      current = step.to;
    }
  }

  return { status: current, events };
}
