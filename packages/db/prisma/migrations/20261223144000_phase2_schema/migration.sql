-- Required for case-insensitive user email uniqueness.
CREATE EXTENSION IF NOT EXISTS "citext";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "Diet" AS ENUM ('veg', 'jain', 'eggetarian', 'nonveg');

-- CreateEnum
CREATE TYPE "VegType" AS ENUM ('veg', 'egg', 'nonveg');

-- CreateEnum
CREATE TYPE "Allergen" AS ENUM ('dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut');

-- CreateEnum
CREATE TYPE "AllergenDataStatus" AS ENUM ('KNOWN', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "RestaurantCuisine" AS ENUM ('Biryani', 'Chinese', 'Desserts', 'Healthy', 'North Indian', 'Seafood', 'South Indian', 'Street Food');

-- CreateEnum
CREATE TYPE "TokenKind" AS ENUM ('EVAL', 'PERSONAL', 'CHAT_BRIDGE');

-- CreateEnum
CREATE TYPE "CartStatus" AS ENUM ('ACTIVE', 'CONVERTED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "ConfirmationStatus" AS ENUM ('PENDING', 'CONSUMED', 'INVALIDATED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "HighValueApprovalChannel" AS ENUM ('WEB_UI', 'MCP_ELICITATION', 'TEST');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OrderActor" AS ENUM ('USER', 'SIMULATOR');

-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('USER', 'ASSISTANT', 'TOOL', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ToolInvocationStatus" AS ENUM ('STARTED', 'SUCCEEDED', 'FAILED');

-- AlterTable
ALTER TABLE "system_metadata" ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "catalogue_imports" (
    "id" UUID NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "archiveSha256" VARCHAR(64) NOT NULL,
    "sourceChecksumVerified" BOOLEAN NOT NULL,
    "cityCount" INTEGER NOT NULL,
    "restaurantCount" INTEGER NOT NULL,
    "dishCount" INTEGER NOT NULL,
    "knownAllergenCount" INTEGER NOT NULL,
    "unknownAllergenCount" INTEGER NOT NULL,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalogue_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cities" (
    "name" VARCHAR(64) NOT NULL,
    "centroidLat" DECIMAL(9,6) NOT NULL,
    "centroidLng" DECIMAL(9,6) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cities_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "restaurants" (
    "id" VARCHAR(4) NOT NULL,
    "name" TEXT NOT NULL,
    "cityName" TEXT NOT NULL,
    "cuisine" "RestaurantCuisine" NOT NULL,
    "description" TEXT NOT NULL,
    "lat" DECIMAL(9,6) NOT NULL,
    "lng" DECIMAL(9,6) NOT NULL,
    "rating" DECIMAL(2,1) NOT NULL,
    "openHoursRaw" TEXT NOT NULL,
    "openMinutes" INTEGER,
    "closeMinutes" INTEGER,
    "isOpen" BOOLEAN NOT NULL,
    "priceBand" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "restaurants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dishes" (
    "id" VARCHAR(5) NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "vegType" "VegType" NOT NULL,
    "jainFriendly" BOOLEAN NOT NULL,
    "spiceLevel" INTEGER NOT NULL,
    "allergenDataStatus" "AllergenDataStatus" NOT NULL DEFAULT 'UNKNOWN',
    "sourceAllergensRaw" JSONB,
    "pricePaise" INTEGER NOT NULL,
    "prepMinutes" INTEGER NOT NULL,
    "rating" DECIMAL(2,1) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "dishes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dish_allergens" (
    "dishId" TEXT NOT NULL,
    "allergen" "Allergen" NOT NULL,

    CONSTRAINT "dish_allergens_pkey" PRIMARY KEY ("dishId","allergen")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" CITEXT NOT NULL,
    "passwordHash" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "isEvalUser" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_profiles" (
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "diet" "Diet" NOT NULL,
    "defaultBudgetPaise" INTEGER NOT NULL,
    "maxSpiceLevel" INTEGER,
    "favoriteCuisines" "RestaurantCuisine"[] DEFAULT ARRAY[]::"RestaurantCuisine"[],
    "cityName" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "addresses" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "line1" TEXT NOT NULL,
    "line2" TEXT,
    "cityName" TEXT NOT NULL,
    "pincode" VARCHAR(12) NOT NULL,
    "lat" DECIMAL(9,6),
    "lng" DECIMAL(9,6),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_tokens" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "kind" "TokenKind" NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carts" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "status" "CartStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 0,
    "budgetLimitPaise" INTEGER,
    "maxEtaMinutes" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_items" (
    "id" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "dishId" VARCHAR(5) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "notes" VARCHAR(200),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_confirmations" (
    "id" UUID NOT NULL,
    "previewId" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "userId" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "cartVersion" INTEGER NOT NULL,
    "profileVersion" INTEGER NOT NULL,
    "cartFingerprint" VARCHAR(64) NOT NULL,
    "totalPaise" INTEGER NOT NULL,
    "etaMinutes" INTEGER NOT NULL,
    "snapshotJson" JSONB NOT NULL,
    "status" "ConfirmationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "requiresHighValueApproval" BOOLEAN NOT NULL DEFAULT false,
    "highValueApprovedAt" TIMESTAMPTZ(3),
    "highValueApprovalChannel" "HighValueApprovalChannel",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMPTZ(3),
    "invalidatedAt" TIMESTAMPTZ(3),

    CONSTRAINT "order_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "confirmationId" UUID NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'PLACED',
    "subtotalPaise" INTEGER NOT NULL,
    "feePaise" INTEGER NOT NULL DEFAULT 0,
    "taxPaise" INTEGER NOT NULL DEFAULT 0,
    "totalPaise" INTEGER NOT NULL,
    "etaMinutes" INTEGER NOT NULL,
    "deliveryCityName" TEXT NOT NULL,
    "deliveryAddressSnapshot" JSONB NOT NULL,
    "deliveryLat" DECIMAL(9,6) NOT NULL,
    "deliveryLng" DECIMAL(9,6) NOT NULL,
    "placedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "dishId" VARCHAR(5) NOT NULL,
    "dishName" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPricePaise" INTEGER NOT NULL,
    "lineTotalPaise" INTEGER NOT NULL,
    "prepMinutes" INTEGER NOT NULL,
    "notes" VARCHAR(200),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_status_events" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "fromStatus" "OrderStatus",
    "toStatus" "OrderStatus" NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "actor" "OrderActor" NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_status_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_simulations" (
    "orderId" UUID NOT NULL,
    "prepMinutes" INTEGER NOT NULL,
    "travelMinutes" INTEGER NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3) NOT NULL,
    "preparingAt" TIMESTAMPTZ(3) NOT NULL,
    "outForDeliveryAt" TIMESTAMPTZ(3) NOT NULL,
    "deliveredAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "order_simulations_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" TEXT,
    "stateJson" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_messages" (
    "id" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "role" "MessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "provider" TEXT,
    "model" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_invocations" (
    "id" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "messageId" UUID,
    "toolName" TEXT NOT NULL,
    "argumentsRedacted" JSONB NOT NULL,
    "resultSummary" JSONB,
    "status" "ToolInvocationStatus" NOT NULL DEFAULT 'STARTED',
    "errorCode" TEXT,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tool_invocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "catalogue_imports_completedAt_idx" ON "catalogue_imports"("completedAt");

-- CreateIndex
CREATE INDEX "restaurants_cityName_isOpen_idx" ON "restaurants"("cityName", "isOpen");

-- CreateIndex
CREATE INDEX "restaurants_cuisine_idx" ON "restaurants"("cuisine");

-- CreateIndex
CREATE INDEX "dishes_restaurantId_idx" ON "dishes"("restaurantId");

-- CreateIndex
CREATE INDEX "dishes_pricePaise_idx" ON "dishes"("pricePaise");

-- CreateIndex
CREATE INDEX "dishes_vegType_idx" ON "dishes"("vegType");

-- CreateIndex
CREATE INDEX "dish_allergens_allergen_idx" ON "dish_allergens"("allergen");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "user_profiles_cityName_idx" ON "user_profiles"("cityName");

-- CreateIndex
CREATE INDEX "addresses_userId_idx" ON "addresses"("userId");

-- CreateIndex
CREATE INDEX "addresses_cityName_idx" ON "addresses"("cityName");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_tokenHash_key" ON "sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_idx" ON "sessions"("userId");

-- CreateIndex
CREATE INDEX "sessions_expiresAt_idx" ON "sessions"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "api_tokens_tokenHash_key" ON "api_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "api_tokens_userId_idx" ON "api_tokens"("userId");

-- CreateIndex
CREATE INDEX "api_tokens_expiresAt_idx" ON "api_tokens"("expiresAt");

-- CreateIndex
CREATE INDEX "carts_userId_idx" ON "carts"("userId");

-- CreateIndex
CREATE INDEX "carts_restaurantId_idx" ON "carts"("restaurantId");

-- CreateIndex
CREATE INDEX "cart_items_dishId_idx" ON "cart_items"("dishId");

-- CreateIndex
CREATE UNIQUE INDEX "cart_items_cartId_dishId_key" ON "cart_items"("cartId", "dishId");

-- CreateIndex
CREATE UNIQUE INDEX "order_confirmations_previewId_key" ON "order_confirmations"("previewId");

-- CreateIndex
CREATE UNIQUE INDEX "order_confirmations_tokenHash_key" ON "order_confirmations"("tokenHash");

-- CreateIndex
CREATE INDEX "order_confirmations_userId_cartId_status_idx" ON "order_confirmations"("userId", "cartId", "status");

-- CreateIndex
CREATE INDEX "order_confirmations_expiresAt_idx" ON "order_confirmations"("expiresAt");

-- CreateIndex
CREATE INDEX "order_confirmations_status_idx" ON "order_confirmations"("status");

-- CreateIndex
CREATE UNIQUE INDEX "orders_confirmationId_key" ON "orders"("confirmationId");

-- CreateIndex
CREATE INDEX "orders_userId_placedAt_idx" ON "orders"("userId", "placedAt");

-- CreateIndex
CREATE INDEX "orders_status_idx" ON "orders"("status");

-- CreateIndex
CREATE INDEX "orders_restaurantId_idx" ON "orders"("restaurantId");

-- CreateIndex
CREATE INDEX "order_items_orderId_idx" ON "order_items"("orderId");

-- CreateIndex
CREATE INDEX "order_items_dishId_idx" ON "order_items"("dishId");

-- CreateIndex
CREATE INDEX "order_status_events_orderId_occurredAt_idx" ON "order_status_events"("orderId", "occurredAt");

-- CreateIndex
CREATE INDEX "conversations_userId_idx" ON "conversations"("userId");

-- CreateIndex
CREATE INDEX "conversation_messages_conversationId_createdAt_idx" ON "conversation_messages"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "tool_invocations_conversationId_createdAt_idx" ON "tool_invocations"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "tool_invocations_messageId_idx" ON "tool_invocations"("messageId");

-- AddForeignKey
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_cityName_fkey" FOREIGN KEY ("cityName") REFERENCES "cities"("name") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dish_allergens" ADD CONSTRAINT "dish_allergens_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "dishes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_cityName_fkey" FOREIGN KEY ("cityName") REFERENCES "cities"("name") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_cityName_fkey" FOREIGN KEY ("cityName") REFERENCES "cities"("name") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "dishes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "carts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_confirmationId_fkey" FOREIGN KEY ("confirmationId") REFERENCES "order_confirmations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_deliveryCityName_fkey" FOREIGN KEY ("deliveryCityName") REFERENCES "cities"("name") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "dishes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_simulations" ADD CONSTRAINT "order_simulations_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_invocations" ADD CONSTRAINT "tool_invocations_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_invocations" ADD CONSTRAINT "tool_invocations_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "conversation_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Check constraints and partial unique indexes not representable in Prisma schema.
ALTER TABLE "catalogue_imports"
  ADD CONSTRAINT "catalogue_imports_checks" CHECK (
    "sourceUrl" <> ''
    AND "archiveSha256" ~ '^[0-9a-f]{64}$'
    AND "cityCount" >= 0
    AND "restaurantCount" >= 0
    AND "dishCount" >= 0
    AND "knownAllergenCount" >= 0
    AND "unknownAllergenCount" >= 0
  );

ALTER TABLE "cities"
  ADD CONSTRAINT "cities_coordinates_check" CHECK (
    "name" <> ''
    AND "centroidLat" BETWEEN -90 AND 90
    AND "centroidLng" BETWEEN -180 AND 180
    AND "timezone" <> ''
  );

ALTER TABLE "restaurants"
  ADD CONSTRAINT "restaurants_checks" CHECK (
    "id" ~ '^R[0-9]{3}$'
    AND "name" <> ''
    AND "cityName" <> ''
    AND "description" <> ''
    AND "lat" BETWEEN -90 AND 90
    AND "lng" BETWEEN -180 AND 180
    AND "rating" BETWEEN 0 AND 5
    AND "openHoursRaw" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND ("openMinutes" IS NULL) = ("closeMinutes" IS NULL)
    AND ("openMinutes" IS NULL OR "openMinutes" BETWEEN 0 AND 1439)
    AND ("closeMinutes" IS NULL OR "closeMinutes" BETWEEN 0 AND 1439)
    AND "priceBand" BETWEEN 1 AND 4
  );

ALTER TABLE "dishes"
  ADD CONSTRAINT "dishes_checks" CHECK (
    "id" ~ '^D[0-9]{4}$'
    AND "name" <> ''
    AND "spiceLevel" BETWEEN 0 AND 5
    AND "pricePaise" > 0
    AND "prepMinutes" > 0
    AND "rating" BETWEEN 0 AND 5
  );

ALTER TABLE "users"
  ADD CONSTRAINT "users_checks" CHECK (
    char_length("email") > 0
    AND ("passwordHash" IS NULL OR char_length("passwordHash") > 0)
  );

ALTER TABLE "user_profiles"
  ADD CONSTRAINT "user_profiles_checks" CHECK (
    "name" <> ''
    AND "defaultBudgetPaise" > 0
    AND ("maxSpiceLevel" IS NULL OR "maxSpiceLevel" BETWEEN 0 AND 5)
    AND "version" >= 1
  );

ALTER TABLE "addresses"
  ADD CONSTRAINT "addresses_checks" CHECK (
    "label" <> ''
    AND "line1" <> ''
    AND "pincode" <> ''
    AND ("lat" IS NULL) = ("lng" IS NULL)
    AND ("lat" IS NULL OR "lat" BETWEEN -90 AND 90)
    AND ("lng" IS NULL OR "lng" BETWEEN -180 AND 180)
  );

CREATE UNIQUE INDEX "addresses_one_default_per_user"
  ON "addresses" ("userId")
  WHERE "isDefault" = true;

ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_checks" CHECK (
    "tokenHash" ~ '^[0-9a-f]{64}$'
    AND "expiresAt" > "createdAt"
    AND ("revokedAt" IS NULL OR "revokedAt" >= "createdAt")
  );

ALTER TABLE "api_tokens"
  ADD CONSTRAINT "api_tokens_checks" CHECK (
    "tokenHash" ~ '^[0-9a-f]{64}$'
    AND ("expiresAt" IS NULL OR "expiresAt" > "createdAt")
    AND ("revokedAt" IS NULL OR "revokedAt" >= "createdAt")
  );

ALTER TABLE "carts"
  ADD CONSTRAINT "carts_checks" CHECK (
    "version" >= 0
    AND ("budgetLimitPaise" IS NULL OR "budgetLimitPaise" > 0)
    AND ("maxEtaMinutes" IS NULL OR "maxEtaMinutes" BETWEEN 1 AND 180)
  );

CREATE UNIQUE INDEX "carts_one_active_per_user"
  ON "carts" ("userId")
  WHERE "status" = 'ACTIVE';

ALTER TABLE "cart_items"
  ADD CONSTRAINT "cart_items_checks" CHECK (
    "quantity" BETWEEN 1 AND 20
    AND ("notes" IS NULL OR char_length("notes") <= 200)
  );

ALTER TABLE "order_confirmations"
  ADD CONSTRAINT "order_confirmations_checks" CHECK (
    "cartVersion" >= 0
    AND "profileVersion" >= 1
    AND "cartFingerprint" ~ '^[0-9a-f]{64}$'
    AND "totalPaise" >= 0
    AND "etaMinutes" > 0
    AND "expiresAt" > "createdAt"
    AND "requiresHighValueApproval" = ("totalPaise" > 200000)
    AND ("highValueApprovedAt" IS NULL) = ("highValueApprovalChannel" IS NULL)
    AND ("highValueApprovedAt" IS NULL OR "requiresHighValueApproval")
  );

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_checks" CHECK (
    "subtotalPaise" >= 0
    AND "feePaise" >= 0
    AND "taxPaise" >= 0
    AND "totalPaise" >= 0
    AND "totalPaise" = "subtotalPaise" + "feePaise" + "taxPaise"
    AND "etaMinutes" > 0
    AND "deliveryLat" BETWEEN -90 AND 90
    AND "deliveryLng" BETWEEN -180 AND 180
    AND ("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL)
  );

ALTER TABLE "order_items"
  ADD CONSTRAINT "order_items_checks" CHECK (
    "dishName" <> ''
    AND "quantity" BETWEEN 1 AND 20
    AND "unitPricePaise" >= 0
    AND "lineTotalPaise" >= 0
    AND "lineTotalPaise" = "unitPricePaise" * "quantity"
    AND "prepMinutes" > 0
  );

ALTER TABLE "order_status_events"
  ADD CONSTRAINT "order_status_events_checks" CHECK (
    "fromStatus" IS NULL OR "fromStatus" <> "toStatus"
  );

ALTER TABLE "order_simulations"
  ADD CONSTRAINT "order_simulations_checks" CHECK (
    "prepMinutes" >= 2
    AND "travelMinutes" >= 1
    AND "acceptedAt" < "preparingAt"
    AND "preparingAt" <= "outForDeliveryAt"
    AND "outForDeliveryAt" < "deliveredAt"
  );

ALTER TABLE "conversation_messages"
  ADD CONSTRAINT "conversation_messages_checks" CHECK (
    ("inputTokens" IS NULL OR "inputTokens" >= 0)
    AND ("outputTokens" IS NULL OR "outputTokens" >= 0)
  );

ALTER TABLE "tool_invocations"
  ADD CONSTRAINT "tool_invocations_checks" CHECK (
    "toolName" <> ''
    AND ("latencyMs" IS NULL OR "latencyMs" >= 0)
  );
