import type {
  AllergenDataStatus,
  CanonicalAllergen,
  DishVegType,
  ProfileDiet,
} from './allergens.js';
import type { AddToCartInput } from './cart.js';
import type { CatalogueRestaurant } from './catalogue.js';
import type { Coordinates } from './eta.js';
import type { PricingBreakdown } from './pricing.js';
import type { OrderStatus } from './simulation.js';

export type HighValueApprovalChannel = 'WEB_UI' | 'MCP_ELICITATION' | 'TEST';
export type CartStatusValue = 'ACTIVE' | 'CONVERTED' | 'ABANDONED';

export interface CitySummary {
  name: string;
  centroidLat: number;
  centroidLng: number;
  timezone: string;
}

export interface CatalogueRepository {
  listCities(): Promise<CitySummary[]>;
  getCity(name: string): Promise<CitySummary | null>;
  listRestaurantsForCity(cityName: string): Promise<CatalogueRestaurant[]>;
  getRestaurant(restaurantId: string): Promise<CatalogueRestaurant | null>;
}

export interface UserProfileSnapshot {
  userId: string;
  name: string;
  cityName: string;
  diet: ProfileDiet;
  allergens: CanonicalAllergen[];
  defaultBudgetPaise: number;
  maxSpiceLevel: number | null;
  version: number;
}

export interface DeliveryAddressSnapshot {
  id: string;
  label: string;
  line1: string;
  line2: string | null;
  cityName: string;
  pincode: string;
  lat: number | null;
  lng: number | null;
}

export interface UserCommerceContext {
  profile: UserProfileSnapshot;
  destination: Coordinates;
  destinationCityName: string;
  defaultAddress: DeliveryAddressSnapshot | null;
}

export interface UserCommerceRepository {
  getContext(userId: string): Promise<UserCommerceContext | null>;
}

export interface CartLineSnapshot {
  dishId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  prepMinutes: number;
  notes: string | null;
}

export interface CartSnapshot {
  cartId: string | null;
  userId: string;
  restaurant: {
    id: string;
    name: string;
    cityName: string;
    cuisine: string;
    isOpen: boolean;
  } | null;
  status: CartStatusValue | null;
  version: number;
  items: CartLineSnapshot[];
  pricing: PricingBreakdown;
  etaMinutes: number | null;
  budgetCapPaise: number;
  budgetLimitPaise: number | null;
  maxEtaMinutes: number | null;
}

export interface CartRepository {
  getActiveCart(userId: string): Promise<CartSnapshot>;
  applyAddToCart(userId: string, input: AddToCartInput): Promise<CartSnapshot>;
}

export interface PreviewOrderResult {
  previewId: string;
  confirmationId: string;
  requiresHighValueApproval: boolean;
  totalPaise: number;
  etaMinutes: number;
  expiresAt: Date;
  snapshot: Record<string, unknown>;
}

export interface HighValueApprovalResult {
  previewId: string;
  highValueApprovedAt: Date;
  highValueApprovalChannel: HighValueApprovalChannel;
}

export interface OrderStatusEventSnapshot {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  occurredAt: Date;
  actor: 'USER' | 'SIMULATOR';
  reason: string | null;
}

export interface OrderSummary {
  id: string;
  userId: string;
  restaurant: {
    id: string;
    name: string;
    cityName: string;
  };
  status: OrderStatus;
  subtotalPaise: number;
  feePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMinutes: number;
  deliveryCityName: string;
  deliveryAddressSnapshot: Record<string, unknown>;
  deliveryLat: number;
  deliveryLng: number;
  placedAt: Date;
  cancelledAt: Date | null;
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
    prepMinutes: number;
    notes: string | null;
  }>;
  statusEvents: OrderStatusEventSnapshot[];
  simulation: {
    prepMinutes: number;
    travelMinutes: number;
    acceptedAt: Date;
    preparingAt: Date;
    outForDeliveryAt: Date;
    deliveredAt: Date;
  } | null;
}

export interface OrderRepository {
  createPreview(
    userId: string,
    options?: { now?: Date; ttlMinutes?: number },
  ): Promise<PreviewOrderResult>;
  approveHighValue(
    userId: string,
    previewId: string,
    channel: HighValueApprovalChannel,
    now?: Date,
  ): Promise<HighValueApprovalResult>;
  placeOrder(
    userId: string,
    confirmationId: string,
    options?: { now?: Date },
  ): Promise<OrderSummary>;
  trackOrders(
    userId: string,
    options?: { orderId?: string; limit?: number; now?: Date },
  ): Promise<OrderSummary[]>;
  cancelOrder(
    userId: string,
    orderId: string,
    options?: { reason?: string; now?: Date },
  ): Promise<OrderSummary>;
}

export interface DishRecordSnapshot {
  id: string;
  restaurantId: string;
  name: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergenDataStatus: AllergenDataStatus;
  allergens: CanonicalAllergen[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}
