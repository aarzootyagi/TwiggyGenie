import {
  DEFAULT_CONFIRMATION_TTL_MINUTES,
  DomainError,
  advanceSimulation,
  assertConfirmationUsable,
  assertOrderCancellable,
  buildCartFingerprint,
  confirmationExpiry,
  createSimulationPlan,
  evaluateCart,
  generateOpaqueToken,
  generatePreviewId,
  hashToken,
  requiresHighValueApproval,
  type CartDish,
  type CartEvaluation,
  type CartState,
  type ConfirmationContext,
  type HighValueApprovalChannel,
  type HighValueApprovalResult,
  type OrderRepository,
  type OrderStatus,
  type OrderStatusEventSnapshot,
  type OrderSummary,
  type PreviewOrderResult,
  type UserCommerceContext,
} from '@twiggy/domain';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import {
  TRANSACTION_OPTIONS,
  findActiveCartRow,
  loadUserCommerceContext,
  lockActiveCart,
  lockCartById,
  lockOrderById,
  type DbClient,
} from './commerce-helpers.js';
import { mapRestaurantRow, type RestaurantWithDishes } from './mappings.js';

const ORDER_INCLUDE = {
  restaurant: { select: { id: true, name: true, cityName: true } },
  items: { orderBy: { dishId: 'asc' } },
  statusEvents: { orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] },
  simulation: true,
} satisfies Prisma.OrderInclude;

type OrderWithDetails = Prisma.OrderGetPayload<{
  include: {
    restaurant: { select: { id: true; name: true; cityName: true } };
    items: true;
    statusEvents: true;
    simulation: true;
  };
}>;

type OrderWithSimulation = Prisma.OrderGetPayload<{
  include: { simulation: true };
}>;

function resolveNow(now?: Date): Date {
  const value = now ?? new Date();
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new DomainError('INVALID_ARGUMENT', 'now must be a valid date.');
  }
  return value;
}

function toJsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function toRecord(value: Prisma.JsonValue): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

async function findOrderWithDetails(
  client: DbClient,
  where: Prisma.OrderWhereUniqueInput,
): Promise<OrderWithDetails | null> {
  return client.order.findUnique({ where, include: ORDER_INCLUDE });
}

async function lockAndLoadOwnedOrder(
  client: DbClient,
  userId: string,
  orderId: string,
): Promise<OrderWithSimulation | null> {
  const exists = await client.order.findFirst({
    where: { id: orderId, userId },
    select: { id: true },
  });
  if (exists === null) {
    return null;
  }

  await lockOrderById(client, exists.id);
  const locked = await client.order.findFirst({
    where: { id: exists.id, userId },
    include: { simulation: true },
  });
  return locked;
}

function mapOrderSummary(order: OrderWithDetails): OrderSummary {
  const statusEvents: OrderStatusEventSnapshot[] = order.statusEvents.map((event) => ({
    fromStatus: (event.fromStatus ?? null) as OrderStatus | null,
    toStatus: event.toStatus as OrderStatus,
    occurredAt: event.occurredAt,
    actor: event.actor,
    reason: event.reason,
  }));

  return {
    id: order.id,
    userId: order.userId,
    restaurant: {
      id: order.restaurant.id,
      name: order.restaurant.name,
      cityName: order.restaurant.cityName,
    },
    status: order.status as OrderStatus,
    subtotalPaise: order.subtotalPaise,
    feePaise: order.feePaise,
    taxPaise: order.taxPaise,
    totalPaise: order.totalPaise,
    etaMinutes: order.etaMinutes,
    deliveryCityName: order.deliveryCityName,
    deliveryAddressSnapshot: toRecord(order.deliveryAddressSnapshot),
    deliveryLat: Number(order.deliveryLat),
    deliveryLng: Number(order.deliveryLng),
    placedAt: order.placedAt,
    cancelledAt: order.cancelledAt,
    items: order.items.map((item) => ({
      dishId: item.dishId,
      dishName: item.dishName,
      quantity: item.quantity,
      unitPricePaise: item.unitPricePaise,
      lineTotalPaise: item.lineTotalPaise,
      prepMinutes: item.prepMinutes,
      notes: item.notes,
    })),
    statusEvents,
    simulation:
      order.simulation === null
        ? null
        : {
            prepMinutes: order.simulation.prepMinutes,
            travelMinutes: order.simulation.travelMinutes,
            acceptedAt: order.simulation.acceptedAt,
            preparingAt: order.simulation.preparingAt,
            outForDeliveryAt: order.simulation.outForDeliveryAt,
            deliveredAt: order.simulation.deliveredAt,
          },
  };
}

function buildCartStateFromRow(
  cart: NonNullable<Awaited<ReturnType<typeof findActiveCartRow>>>,
): CartState {
  return {
    restaurantId: cart.restaurantId,
    version: cart.version,
    items: [...cart.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((item) => ({
        dishId: item.dishId,
        quantity: item.quantity,
        notes: item.notes,
      })),
    budgetLimitPaise: cart.budgetLimitPaise,
    maxEtaMinutes: cart.maxEtaMinutes,
  };
}

interface EvaluatedCartContext {
  context: UserCommerceContext;
  restaurant: RestaurantWithDishes;
  evaluation: CartEvaluation;
  cartFingerprint: string;
  cartId: string;
  cartVersion: number;
}

function buildCartFingerprintValue(params: {
  userId: string;
  cartId: string;
  restaurantId: string;
  cartVersion: number;
  profileVersion: number;
  evaluation: CartEvaluation;
  context: UserCommerceContext;
}): string {
  const sortedLines = [...params.evaluation.lines].sort((a, b) =>
    a.dish.id.localeCompare(b.dish.id),
  );

  return buildCartFingerprint({
    userId: params.userId,
    cartId: params.cartId,
    restaurantId: params.restaurantId,
    cartVersion: params.cartVersion,
    profileVersion: params.profileVersion,
    items: sortedLines.map((line) => ({
      dishId: line.dish.id,
      quantity: line.quantity,
      unitPricePaise: line.unitPricePaise,
      lineTotalPaise: line.lineTotalPaise,
      prepMinutes: line.dish.prepMinutes,
      notes: line.notes,
    })),
    destination: params.context.destination,
    destinationCityName: params.context.destinationCityName,
    address: params.context.defaultAddress,
    subtotalPaise: params.evaluation.pricing.subtotalPaise,
    feePaise: params.evaluation.pricing.feePaise,
    taxPaise: params.evaluation.pricing.taxPaise,
    totalPaise: params.evaluation.pricing.totalPaise,
    etaMinutes: params.evaluation.etaMinutes,
  });
}

async function evaluateCurrentCart(
  client: DbClient,
  userId: string,
  cartRow: NonNullable<Awaited<ReturnType<typeof findActiveCartRow>>>,
): Promise<EvaluatedCartContext> {
  const context = await loadUserCommerceContext(client, userId);
  if (context === null) {
    throw new DomainError('NOT_FOUND', 'User profile was not found.', { userId });
  }

  const restaurantRow = await client.restaurant.findUnique({
    where: { id: cartRow.restaurantId },
    include: { dishes: { include: { allergens: true } } },
  });
  if (restaurantRow === null) {
    throw new DomainError('NOT_FOUND', 'Restaurant was not found.', {
      restaurantId: cartRow.restaurantId,
    });
  }

  const restaurant = mapRestaurantRow(restaurantRow);
  const dishesById = new Map<string, CartDish>(restaurant.dishes.map((dish) => [dish.id, dish]));

  const evaluation = evaluateCart({
    cart: buildCartStateFromRow(cartRow),
    profile: { ...context.profile, deliveryCityName: context.destinationCityName },
    restaurant,
    dishesById,
    destination: context.destination,
    feePaise: 0,
    taxPaise: 0,
  });

  return {
    context,
    restaurant: restaurantRow,
    evaluation,
    cartFingerprint: buildCartFingerprintValue({
      userId,
      cartId: cartRow.id,
      restaurantId: restaurant.id,
      cartVersion: cartRow.version,
      profileVersion: context.profile.version,
      evaluation,
      context,
    }),
    cartId: cartRow.id,
    cartVersion: cartRow.version,
  };
}

async function syncOrderSimulation(
  client: DbClient,
  order: OrderWithSimulation,
  now: Date,
): Promise<void> {
  if (order.simulation === null || order.status === 'CANCELLED' || order.status === 'DELIVERED') {
    return;
  }

  const advanced = advanceSimulation(
    order.status as OrderStatus,
    {
      placedAt: order.placedAt,
      prepMinutes: order.simulation.prepMinutes,
      travelMinutes: order.simulation.travelMinutes,
      acceptedAt: order.simulation.acceptedAt,
      preparingAt: order.simulation.preparingAt,
      outForDeliveryAt: order.simulation.outForDeliveryAt,
      deliveredAt: order.simulation.deliveredAt,
    },
    now,
  );

  if (advanced.events.length === 0) {
    return;
  }

  await client.orderStatusEvent.createMany({
    data: advanced.events.map((event) => ({
      orderId: order.id,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      occurredAt: event.occurredAt,
      actor: event.actor,
      reason: null,
    })),
  });
  await client.order.update({
    where: { id: order.id },
    data: { status: advanced.status },
  });
}

export class PostgresOrderRepository implements OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createPreview(
    userId: string,
    options: { now?: Date; ttlMinutes?: number } = {},
  ): Promise<PreviewOrderResult> {
    const now = resolveNow(options.now);
    const ttlMinutes = options.ttlMinutes ?? DEFAULT_CONFIRMATION_TTL_MINUTES;

    return this.prisma.$transaction(async (tx) => {
      await lockActiveCart(tx, userId);
      const cartRow = await findActiveCartRow(tx, userId);
      if (cartRow === null || cartRow.items.length === 0) {
        throw new DomainError('CART_EMPTY', 'Cart is empty.');
      }

      const evaluated = await evaluateCurrentCart(tx, userId, cartRow);
      const { context, evaluation } = evaluated;
      const restaurant = mapRestaurantRow(evaluated.restaurant);

      const snapshot = {
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          cityName: restaurant.cityName,
          cuisine: restaurant.cuisine,
          rating: restaurant.rating,
          isOpen: restaurant.isOpen,
        },
        items: [...evaluation.lines]
          .sort((a, b) => a.dish.id.localeCompare(b.dish.id))
          .map((line) => ({
            dishId: line.dish.id,
            name: line.dish.name,
            quantity: line.quantity,
            unitPricePaise: line.unitPricePaise,
            lineTotalPaise: line.lineTotalPaise,
            prepMinutes: line.dish.prepMinutes,
            notes: line.notes,
          })),
        pricing: evaluation.pricing,
        etaMinutes: evaluation.etaMinutes,
        destination: context.destination,
        destinationCityName: context.destinationCityName,
        address: context.defaultAddress,
      };

      await tx.orderConfirmation.updateMany({
        where: { cartId: cartRow.id, status: 'PENDING' },
        data: { status: 'INVALIDATED', invalidatedAt: now },
      });

      const confirmationId = generateOpaqueToken();
      const previewId = generatePreviewId();
      const expiresAt = confirmationExpiry(now, ttlMinutes);
      const highValueRequired = requiresHighValueApproval(evaluation.pricing.totalPaise);

      await tx.orderConfirmation.create({
        data: {
          previewId,
          tokenHash: hashToken(confirmationId),
          userId,
          cartId: cartRow.id,
          restaurantId: restaurant.id,
          cartVersion: cartRow.version,
          profileVersion: context.profile.version,
          cartFingerprint: evaluated.cartFingerprint,
          totalPaise: evaluation.pricing.totalPaise,
          etaMinutes: evaluation.etaMinutes,
          snapshotJson: toJsonInput(snapshot),
          status: 'PENDING',
          expiresAt,
          createdAt: now,
          requiresHighValueApproval: highValueRequired,
        },
      });

      return {
        previewId,
        confirmationId,
        requiresHighValueApproval: highValueRequired,
        totalPaise: evaluation.pricing.totalPaise,
        etaMinutes: evaluation.etaMinutes,
        expiresAt,
        snapshot: snapshot as unknown as Record<string, unknown>,
      };
    }, TRANSACTION_OPTIONS);
  }

  async approveHighValue(
    userId: string,
    previewId: string,
    channel: HighValueApprovalChannel,
    nowInput?: Date,
  ): Promise<HighValueApprovalResult> {
    const now = resolveNow(nowInput);
    if (channel !== 'WEB_UI' && channel !== 'MCP_ELICITATION' && channel !== 'TEST') {
      throw new DomainError('INVALID_ARGUMENT', 'Unsupported high-value approval channel.');
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.orderConfirmation.findUnique({
        where: { previewId },
        select: { id: true, userId: true },
      });
      if (existing === null || existing.userId !== userId) {
        throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid.');
      }

      await tx.$queryRaw`
        SELECT "id" FROM "order_confirmations"
        WHERE "id" = ${existing.id}::uuid
        FOR UPDATE
      `;
      const confirmation = await tx.orderConfirmation.findUnique({
        where: { id: existing.id },
      });
      if (confirmation === null || confirmation.userId !== userId) {
        throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid.');
      }
      if (confirmation.status === 'CONSUMED') {
        throw new DomainError('CONFIRMATION_USED', 'Confirmation has already been used.');
      }
      if (confirmation.status === 'INVALIDATED') {
        throw new DomainError('CART_CHANGED', 'Cart changed after this preview was created.');
      }
      if (confirmation.status === 'EXPIRED' || now.getTime() >= confirmation.expiresAt.getTime()) {
        throw new DomainError('CONFIRMATION_EXPIRED', 'Confirmation has expired.');
      }
      if (!confirmation.requiresHighValueApproval) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          'Confirmation does not require high-value approval.',
        );
      }
      if (confirmation.highValueApprovedAt !== null) {
        if (confirmation.highValueApprovalChannel === null) {
          throw new DomainError(
            'CONFIRMATION_INVALID',
            'Confirmation approval channel is missing.',
          );
        }
        return {
          previewId: confirmation.previewId,
          highValueApprovedAt: confirmation.highValueApprovedAt,
          highValueApprovalChannel: confirmation.highValueApprovalChannel,
        };
      }

      const updated = await tx.orderConfirmation.update({
        where: { id: confirmation.id },
        data: {
          highValueApprovedAt: now,
          highValueApprovalChannel: channel,
        },
      });

      return {
        previewId: updated.previewId,
        highValueApprovedAt: now,
        highValueApprovalChannel: channel,
      };
    }, TRANSACTION_OPTIONS);
  }

  async placeOrder(
    userId: string,
    confirmationId: string,
    options: { now?: Date } = {},
  ): Promise<OrderSummary> {
    const now = resolveNow(options.now);
    if (typeof confirmationId !== 'string' || confirmationId.length === 0) {
      throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid.');
    }
    const tokenHash = hashToken(confirmationId);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.orderConfirmation.findUnique({
        where: { tokenHash },
        select: { id: true, userId: true, cartId: true },
      });
      if (existing === null || existing.userId !== userId) {
        throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid.');
      }

      // Keep lock ordering consistent with cart mutations (cart first, then confirmation).
      await lockCartById(tx, existing.cartId);
      await tx.$queryRaw`
        SELECT "id" FROM "order_confirmations"
        WHERE "id" = ${existing.id}::uuid
        FOR UPDATE
      `;
      const confirmation = await tx.orderConfirmation.findUnique({
        where: { id: existing.id },
      });
      if (confirmation === null || confirmation.userId !== userId) {
        throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid.');
      }
      if (confirmation.status === 'CONSUMED') {
        throw new DomainError('CONFIRMATION_USED', 'Confirmation has already been used.');
      }
      if (confirmation.status === 'INVALIDATED') {
        throw new DomainError('CART_CHANGED', 'Cart changed after this preview was created.');
      }
      if (confirmation.status === 'EXPIRED' || now.getTime() >= confirmation.expiresAt.getTime()) {
        throw new DomainError('CONFIRMATION_EXPIRED', 'Confirmation has expired.');
      }

      const cartRow = await tx.cart.findUnique({
        where: { id: confirmation.cartId },
        include: { items: { orderBy: { createdAt: 'asc' } } },
      });
      if (
        cartRow === null ||
        cartRow.userId !== userId ||
        cartRow.status !== 'ACTIVE' ||
        cartRow.items.length === 0
      ) {
        throw new DomainError('CART_CHANGED', 'Cart changed after this preview was created.');
      }

      const evaluated = await evaluateCurrentCart(tx, userId, cartRow);
      const { context, evaluation } = evaluated;

      const confirmationView = {
        userId: confirmation.userId,
        cartId: confirmation.cartId,
        cartVersion: confirmation.cartVersion,
        profileVersion: confirmation.profileVersion,
        cartFingerprint: confirmation.cartFingerprint,
        totalPaise: confirmation.totalPaise,
        status: confirmation.status,
        expiresAt: confirmation.expiresAt,
        requiresHighValueApproval: confirmation.requiresHighValueApproval,
        highValueApprovedAt: confirmation.highValueApprovedAt,
        highValueApprovalChannel: confirmation.highValueApprovalChannel,
      };
      const confirmationContext: ConfirmationContext = {
        callerUserId: userId,
        cartId: cartRow.id,
        cartVersion: cartRow.version,
        profileVersion: context.profile.version,
        cartFingerprint: evaluated.cartFingerprint,
        totalPaise: evaluation.pricing.totalPaise,
        now,
      };
      assertConfirmationUsable(confirmationView, confirmationContext);

      await tx.orderConfirmation.update({
        where: { id: confirmation.id },
        data: { status: 'CONSUMED', consumedAt: now },
      });

      const plan = createSimulationPlan(now, evaluation.prepMinutes, evaluation.travelMinutes);

      const order = await tx.order.create({
        data: {
          userId,
          restaurantId: evaluated.restaurant.id,
          confirmationId: confirmation.id,
          status: 'PLACED',
          subtotalPaise: evaluation.pricing.subtotalPaise,
          feePaise: evaluation.pricing.feePaise,
          taxPaise: evaluation.pricing.taxPaise,
          totalPaise: evaluation.pricing.totalPaise,
          etaMinutes: evaluation.etaMinutes,
          deliveryCityName: context.destinationCityName,
          deliveryAddressSnapshot: toJsonInput({
            address: context.defaultAddress,
            destinationCityName: context.destinationCityName,
            destination: context.destination,
          }),
          deliveryLat: context.destination.lat.toFixed(6),
          deliveryLng: context.destination.lng.toFixed(6),
          placedAt: now,
          items: {
            create: evaluation.lines.map((line) => ({
              dishId: line.dish.id,
              dishName: line.dish.name,
              quantity: line.quantity,
              unitPricePaise: line.unitPricePaise,
              lineTotalPaise: line.lineTotalPaise,
              prepMinutes: line.dish.prepMinutes,
              notes: line.notes,
            })),
          },
          statusEvents: {
            create: {
              fromStatus: null,
              toStatus: 'PLACED',
              occurredAt: now,
              actor: 'USER',
              reason: 'Order placed',
            },
          },
          simulation: {
            create: {
              prepMinutes: plan.prepMinutes,
              travelMinutes: plan.travelMinutes,
              acceptedAt: plan.acceptedAt,
              preparingAt: plan.preparingAt,
              outForDeliveryAt: plan.outForDeliveryAt,
              deliveredAt: plan.deliveredAt,
            },
          },
        },
        include: ORDER_INCLUDE,
      });

      await tx.cart.update({
        where: { id: cartRow.id },
        data: { status: 'CONVERTED' },
      });
      await tx.orderConfirmation.updateMany({
        where: {
          cartId: cartRow.id,
          status: 'PENDING',
          id: { not: confirmation.id },
        },
        data: { status: 'INVALIDATED', invalidatedAt: now },
      });

      return mapOrderSummary(order);
    }, TRANSACTION_OPTIONS);
  }

  async trackOrders(
    userId: string,
    options: { orderId?: string; limit?: number; now?: Date } = {},
  ): Promise<OrderSummary[]> {
    const now = resolveNow(options.now);
    const limit = options.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
      throw new DomainError('INVALID_ARGUMENT', 'limit must be an integer from 1 to 10.');
    }

    return this.prisma.$transaction(async (tx) => {
      const targetIds: string[] = [];
      if (options.orderId !== undefined) {
        const locked = await lockAndLoadOwnedOrder(tx, userId, options.orderId);
        if (locked === null) {
          throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.');
        }
        await syncOrderSimulation(tx, locked, now);
        targetIds.push(locked.id);
      } else {
        const recent = await tx.order.findMany({
          where: { userId },
          orderBy: { placedAt: 'desc' },
          take: limit,
          select: { id: true },
        });
        for (const order of recent) {
          const locked = await lockAndLoadOwnedOrder(tx, userId, order.id);
          if (locked !== null) {
            await syncOrderSimulation(tx, locked, now);
            targetIds.push(locked.id);
          }
        }
      }

      const details = await tx.order.findMany({
        where: { id: { in: targetIds } },
        include: ORDER_INCLUDE,
      });
      const byId = new Map(details.map((order) => [order.id, order]));
      return targetIds
        .map((id) => byId.get(id))
        .filter((order): order is OrderWithDetails => order !== undefined)
        .map(mapOrderSummary);
    }, TRANSACTION_OPTIONS);
  }

  async cancelOrder(
    userId: string,
    orderId: string,
    options: { reason?: string; now?: Date } = {},
  ): Promise<OrderSummary> {
    const now = resolveNow(options.now);
    const reason = options.reason ?? null;
    if (reason !== null && reason.length > 200) {
      throw new DomainError('INVALID_ARGUMENT', 'reason must be at most 200 characters.');
    }

    return this.prisma.$transaction(async (tx) => {
      const locked = await lockAndLoadOwnedOrder(tx, userId, orderId);
      if (locked === null) {
        throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.');
      }

      await syncOrderSimulation(tx, locked, now);
      const current = await tx.order.findUnique({
        where: { id: locked.id },
        select: { status: true },
      });
      if (current === null) {
        throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.');
      }

      assertOrderCancellable(current.status as OrderStatus);

      await tx.order.update({
        where: { id: locked.id },
        data: { status: 'CANCELLED', cancelledAt: now },
      });
      await tx.orderStatusEvent.create({
        data: {
          orderId: locked.id,
          fromStatus: current.status,
          toStatus: 'CANCELLED',
          occurredAt: now,
          actor: 'USER',
          reason,
        },
      });

      const detailed = await findOrderWithDetails(tx, { id: locked.id });
      if (detailed === null) {
        throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.');
      }
      return mapOrderSummary(detailed);
    }, TRANSACTION_OPTIONS);
  }
}
