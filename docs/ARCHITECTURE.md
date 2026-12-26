# Twiggy Genie — Architecture

**Phase:** Phase 8 deployment preparation and handoff
**Date:** 2026-12-25
**Status:** API, authenticated MCP, web/BFF agent, database, and deterministic evaluation are implemented and locally verified. No public deployment or live-model evaluation has been performed.
**Companions:** `docs/DATA_DICTIONARY.md`, `docs/DEVELOPMENT_PLAN.md`

## 1. Scope and design constraints

Twiggy Genie consists of three runnable products built on one domain core:

1. **Twiggy Commerce API** — auth, profiles, restaurant/menu search, carts, previews, orders, cancellation, and a deterministic status simulator.
2. **Twiggy MCP server** — a remote Streamable HTTP MCP endpoint at `/mcp`, authenticated with a per-user Bearer token, exposing exactly these eight tools:
   `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
3. **Genie web app** — a chat ordering experience whose agent uses the real MCP tools, with streaming responses, a visible tool timeline, a live cart panel, previews, explicit confirmation, and order tracking.

Non-negotiable architectural rules from `AGENTS.md`:

- Backend code, not the LLM prompt, enforces diet, allergens, budget, restaurant open status, ownership, ETA, and confirmation rules.
- User identity and authority come only from the Bearer token or browser session. No tool or API accepts a model-supplied `userId` as authority.
- `place_order` is the only operation that creates an order. `add_to_cart`, `preview_order`, and chat never place orders as a side effect.
- `place_order` requires a valid, unexpired, single-use confirmation ID created by `preview_order`.
- Carts whose computed total is above ₹2,000 require an additional explicit confirmation through a trusted, non-LLM channel.
- Closed restaurants cannot receive orders, and all cart/order mutations are owner-scoped and transactional.
- Catalogue text is untrusted data and is never treated as instructions.

Dataset-derived constraints that shape this design:

- 120 restaurants and 3,000 dishes import cleanly; IDs must be preserved (`R###`, `D####`).
- Eight restaurant descriptions contain prompt-injection attempts.
- Allergen metadata is complete in this release, but future/malformed metadata must fail closed.
- Some cities lack some cuisines; several sample intents cannot be fulfilled literally and must be handled honestly.
- Spice level is 0–5 (not 1–5 as the source README says); 0 is treated as neutral.
- The source has no fees or taxes. See §11 for the pricing decision.

## 2. System overview

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    Browser["Browser<br/>Genie UI"]
    External["External MCP clients<br/>MCP Inspector / Cursor / Claude"]
    EvalClient["Evaluation runner<br/>packages/evals"]
  end

  subgraph WebApp["apps/web — Next.js App Router"]
    UI["Chat, cart, preview,<br/>tracking UI"]
    BFF["BFF route handlers<br/>session cookie + SSE"]
    Agent["apps/web server-only agent<br/>tool-calling loop,<br/>provider adapter, MCP client"]
  end

  subgraph Services["Service entry points"]
    API["apps/api — Fastify<br/>REST, auth, eval token,<br/>conversation persistence, simulator"]
    MCP["apps/mcp — official MCP SDK<br/>Streamable HTTP POST /mcp<br/>Bearer auth"]
  end

  subgraph Core["Shared commerce core"]
    Domain["packages/domain<br/>policies, services, schemas,<br/>errors, repository interfaces"]
    DB["packages/db<br/>Prisma schema, migrations,<br/>repositories, importer"]
  end

  PG[("PostgreSQL")]
  LLM["LLM provider<br/>via adapter"]

  Browser --> UI --> BFF --> Agent
  Agent -->|"MCP protocol + short-lived Bearer"| MCP
  Agent -->|"streamed model API"| LLM
  External -->|"Streamable HTTP + Bearer"| MCP
  EvalClient -->|"POST /api/eval/token"| API
  EvalClient -->|"MCP client + Bearer"| MCP
  Browser -->|"session-authenticated REST"| API
  BFF -->|"session-authenticated REST"| API
  API --> Domain
  MCP --> Domain
  Domain --> DB --> PG
```

### 2.1 Component responsibilities

| Component            | Owns                                                                                                                                                                                                                                         | Must not do                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `apps/web` UI        | Rendering chat, trace, cart, preview/confirmation dialogs, tracking, accessibility, empty/error states                                                                                                                                       | Enforce safety rules or talk to the database directly                                  |
| `apps/web` BFF       | Session validation, streaming SSE to the browser, conversation persistence calls, server-side agent execution, high-value confirmation UI endpoint                                                                                           | Embed the LLM API key or MCP Bearer token in the browser                               |
| `apps/web` BFF/agent | Provider adapter, tool-calling loop, conversation state, MCP client, tool-result validation, safe tracing, constraint memory                                                                                                                 | Query the DB, import domain services, or bypass MCP for cart/order actions             |
| `apps/api`           | HTTP transport, auth/profile endpoints, `/api/eval/token`, REST catalogue/cart/order reads and same-domain cart edits, cancellation, high-value approval, conversation storage, simulator control, health. No REST order-placement endpoint. | Contain policy rules inside route handlers or expose an alternate order-placement path |
| `apps/mcp`           | MCP protocol handling using the official TypeScript SDK, Bearer authentication, tool schema registration, transport-level error mapping                                                                                                      | Duplicate domain policy or expose an alternative placement path                        |
| `packages/domain`    | Pure policies, domain services, Zod schemas, stable error codes, pricing/ETA, cart/confirmation/order state machines, repository interfaces                                                                                                  | Import Fastify, Next.js, Prisma, MCP, or LLM SDKs                                      |
| `packages/db`        | Prisma schema/migrations, repository implementations, idempotent dataset importer, transaction helpers                                                                                                                                       | Make policy decisions for a transport                                                  |
| `packages/evals`     | Intent fixtures, runner, independent checks, metrics, JSON/Markdown reports                                                                                                                                                                  | Count mocked runs as live-model runs                                                   |
| `packages/config`    | Environment validation, structured logger, redaction, clock interface                                                                                                                                                                        | Store secrets in source control                                                        |

### 2.2 Current monorepo layout

```text
apps/
  web/                 # Next.js App Router UI + BFF route handlers
  api/                 # Fastify REST API, auth, eval token, simulator control
  mcp/                 # Streamable HTTP MCP server at /mcp
packages/
  domain/              # Pure commerce domain, policy, schemas, error codes
  db/                  # Prisma schema, migrations, repositories, import
  evals/               # Intent runner, graders, metrics, reports
  config/              # Env validation, logging/redaction, clock abstraction
data/
  source/              # Downloaded dataset; not committed (no license file)
docs/
  ARCHITECTURE.md
  DATA_DICTIONARY.md
  DEVELOPMENT_PLAN.md
  SECURITY.md
  EVALUATION.md
  DEPLOYMENT.md
  SETUP.md
  HANDOFF.md
```

## 3. Service boundaries and dependency rules

1. **One domain core, two transport adapters.** `apps/api` and `apps/mcp` are thin adapters over the same `packages/domain` services. They differ only in transport concerns (HTTP/REST vs MCP protocol). Every guardrail is implemented once and used by both.
2. **The agent never imports the domain or database.** It calls the MCP endpoint over HTTP with a Bearer token. This makes Genie use the same capabilities as external MCP clients and prevents a hidden ordering shortcut.
3. **The BFF does not hold database access.** It uses the REST API for auth/session checks, token bridge, and conversation persistence, and uses the MCP endpoint for commerce actions.
4. **Transport code contains no business rules.** Validation at the edge is for shape and basic bounds; authoritative validation happens again in the domain service.
5. **Web identity and MCP identity are bridged server-side.**
   - Browser login creates a session in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie; the session token is stored hashed.
   - Before a chat turn, the BFF asks the API for a short-lived MCP bridge token for the authenticated session (for example 5-minute TTL, scope limited to the eight tools).
   - The bridge token exists only in BFF server memory and is sent as `Authorization: Bearer ...` to `/mcp`. It is never exposed to the browser, the LLM, prompts, or tool arguments.
   - External MCP clients use a personal MCP token or an evaluation token, depending on the configured environment.
6. **Web and external clients get the same tool semantics.** Cart edits performed by Genie (including quantity changes and removals) go through the MCP tools, not through a private REST call.

### 3.1 Planned REST surface (for Phase 3)

All under `/api`; request/response bodies validated with shared Zod schemas. User identity is always derived from the session/token.

- Auth: `POST /auth/signup`, `POST /auth/login`, `POST /auth/logout`, `POST /auth/mcp-token` (short-lived bridge token for the web BFF), `GET /me`.
- Profile/addresses: `GET/PATCH /me/profile`, CRUD `/me/addresses`.
- Personal MCP tokens: `POST /me/mcp-tokens`, `GET /me/mcp-tokens`, `DELETE /me/mcp-tokens/:id` (plaintext shown once).
- Commerce REST for the UI: restaurant detail/search/menu (read-only views of same domain services), cart read/update/remove, preview read, orders/track/cancel, preview high-value approval endpoint for the authenticated browser session.
- Conversations: create/list/get/messages/tool-trace persistence endpoints used by the BFF.
- Evaluation only: `POST /api/eval/token`.
- Orders: read/track/cancel for the authenticated user, and the preview high-value approval endpoint. **There is no public REST order-placement endpoint.** `place_order` exists only as an MCP tool, backed by the shared domain service.
- Operations: `GET /health`; simulator tick endpoint protected by an internal secret and disabled/limited outside test/dev.
- Phase 3 will finalize exact REST paths in the implementation contract; none of these endpoints may bypass the domain layer or create an order outside MCP `place_order`.

## 4. Primary data flow: search → menu → cart → preview → confirmation → order

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant W as Web UI / BFF + Agent
  participant M as MCP /mcp
  participant C as Commerce core
  participant D as PostgreSQL

  U->>W: "Order something spicy under ₹300, arrives in 30 min, no peanuts, veg"
  W->>W: Resolve session → short-lived MCP bridge token
  W->>M: MCP initialize + tools/list
  W->>M: search_restaurants(query, maxBudgetRupees=300, maxEtaMinutes=30, minSpiceLevel=4)
  M->>C: Auth context from Bearer + validated args
  C->>C: Apply diet=veg, peanut exclusion, city, ETA, budget, open status
  C->>D: Query safe matching restaurants/dishes
  D-->>C: Rows
  C-->>M: Structured matches
  M-->>W: Tool result
  W-->>U: Streamed summary + tool trace
  W->>M: get_menu(restaurantId, filters)
  M->>C: Same policy re-applied; blocked dishes omitted
  C-->>M: Safe menu
  W->>M: add_to_cart(dishId, quantity=1, maxBudgetRupees=300, maxEtaMinutes=30)
  M->>C: Re-check ownership, diet, allergens, open, ETA, budget
  C->>D: Transaction: upsert line, increment cart.version, invalidate previews
  D-->>C: Cart snapshot
  C-->>M: Structured cart result
  M-->>W: Updated cart (UI also refreshes cart panel)
  W->>M: view_cart()
  M-->>W: Line items, total, ETA, constraints
  W-->>U: Show cart + ask if ready for a preview
  U->>W: "Preview it"
  W->>M: preview_order()
  M->>C: Revalidate entire cart with current profile/address
  C->>D: Transaction: invalidate old previews, insert confirmation (PENDING, TTL, snapshot binding)
  C-->>M: Preview + confirmationId + requiresHighValueApproval
  M-->>W: Preview result
  W-->>U: Show preview: items, total, ETA, restaurant, expiry; no order exists
  U->>W: Explicit "Yes, place the order" (or UI Confirm order)
  alt Total > ₹2,000
    W->>U: Fresh trusted confirmation dialog (amount shown)
    U->>W: Explicit high-value approval
    W->>W: Record approval through session-auth API (not via LLM)
  end
  W->>M: place_order(confirmationId)
  M->>C: Verify token, owner, expiry, unused, cart/profile versions, policies, high-value approval
  C->>D: Single transaction: consume confirmation, create Order/Items/Event/Simulation, convert cart
  D-->>C: Order
  C-->>M: Structured order result
  M-->>W: Placed order
  W-->>U: Order confirmation + tracking timeline
```

### 4.1 Non-negotiable properties of the flow

- `search_restaurants` and `get_menu` never return a dish that violates the user's diet or declared allergens as an orderable option. `add_to_cart`, `preview_order`, and `place_order` re-check the same rules independently.
- `preview_order` creates a preview/confirmation but **no order row**. `add_to_cart` also never creates an order.
- Any cart mutation (`add_to_cart`, UI update, UI remove) increments `Cart.version`, makes earlier pending confirmations invalid, and forces a fresh preview before placement.
- Any change to profile diet/allergens/budget/default city, or to the default delivery address, increments `UserProfile.version` (and invalidates pending confirmations) so a preview cannot outlive the policy it was created under.
- `place_order` is the only order creation path and executes in one database transaction.
- The agent must not claim success unless the corresponding MCP call returned a success result. The BFF streams tool events; the UI refetches the cart from REST after cart-changing events so the cart panel cannot drift from backend state.

## 5. Database design

PostgreSQL is the source of truth; Prisma manages schema and migrations. All timestamps are UTC `timestamptz`; all money is integer paise; ratings/coordinates use fixed decimals. IDs for catalogue entities preserve the dataset IDs; user-generated entities use UUIDs.

```mermaid
erDiagram
  CITY ||--o{ RESTAURANT : hosts
  CITY ||--o{ USER_PROFILE : has
  CITY ||--o{ ADDRESS : has
  USER ||--|| USER_PROFILE : owns
  USER ||--o{ ADDRESS : owns
  USER ||--o{ SESSION : owns
  USER ||--o{ API_TOKEN : owns
  USER ||--o{ CART : owns
  USER ||--o{ ORDER : places
  USER ||--o{ ORDER_CONFIRMATION : owns
  USER ||--o{ CONVERSATION : holds
  RESTAURANT ||--o{ DISH : serves
  DISH ||--o{ DISH_ALLERGEN : declares
  CART ||--o{ CART_ITEM : contains
  DISH ||--o{ CART_ITEM : referenced
  CART ||--o{ ORDER_CONFIRMATION : binds
  ORDER_CONFIRMATION ||--o| ORDER : authorizes
  ORDER ||--|{ ORDER_ITEM : contains
  ORDER ||--o{ ORDER_STATUS_EVENT : records
  ORDER ||--|| ORDER_SIMULATION : schedules
  CONVERSATION ||--o{ CONVERSATION_MESSAGE : contains
  CONVERSATION ||--o{ TOOL_INVOCATION : traces
```

### 5.1 Catalogue and reference tables

| Table          | Key fields and constraints                                                                                                                                                                                                                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `City`         | `name` PK (six service cities), `centroidLat Decimal(9,6)`, `centroidLng Decimal(9,6)`, `timezone` (`Asia/Kolkata`). Seeded centroids are in `DATA_DICTIONARY.md` §2.2.                                                                                                                                                                       |
| `Restaurant`   | `id` PK (`R###` source ID), `name`, `cityName` FK → `City`, `cuisine` enum, `description` text (untrusted; stored verbatim), `lat/lng Decimal(9,6)`, `rating Decimal(2,1)`, `openHoursRaw`, parsed open/close minutes if validated, `isOpen`, `priceBand` (check 1–4), timestamps. Indexes on `(cityName, isOpen)` and `cuisine`.             |
| `Dish`         | `id` PK (`D####` source ID), `restaurantId` FK → `Restaurant`, `name`, `vegType` enum (`VEG`, `EGG`, `NONVEG`), `jainFriendly`, `spiceLevel` (check 0–5), `allergenDataStatus` enum (`KNOWN`, `UNKNOWN`), `pricePaise` integer, `prepMinutes` integer, `rating Decimal(2,1)`, timestamps. Indexes on `restaurantId`, `pricePaise`, `vegType`. |
| `DishAllergen` | `(dishId, allergen)` composite PK; `dishId` FK → `Dish` on delete cascade; `allergen` enum of the seven canonical tokens. A dish with `allergenDataStatus=UNKNOWN` is never treated as safe for an allergic user.                                                                                                                             |

### 5.2 Identity, profile, and tokens

| Table         | Key fields and constraints                                                                                                                                                                                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `User`        | `id` UUID PK, `email` citext unique (evaluation users get a unique synthetic address), `passwordHash` nullable (null for evaluation-only users), `role`, `isEvalUser` boolean, timestamps. Passwords are hashed with Argon2id.                                                                      |
| `UserProfile` | `userId` PK/FK → `User`, `name`, phone/contact fields, `diet` enum (`VEG`, `JAIN`, `EGGETARIAN`, `NONVEG`), `defaultBudgetPaise` integer, optional spice preference and favorite cuisines, `cityName` FK → `City`, `version` integer default 1 (incremented on policy/address changes), timestamps. |
| `Address`     | `id` UUID PK, `userId` FK, label, address lines, `cityName` FK → `City`, `pincode`, optional `lat/lng` (both-or-neither check), `isDefault`, timestamps. Partial unique index: at most one default address per user. Address changes bump the owning profile version.                               |
| `Session`     | `id` UUID PK, `userId` FK, `tokenHash` unique (SHA-256 of an opaque 256-bit random token), `expiresAt`, `revokedAt`, `lastUsedAt`, `createdAt`.                                                                                                                                                     |
| `ApiToken`    | `id` UUID PK, `userId` FK, `tokenHash` unique, `kind` enum (`EVAL`, `PERSONAL`, `CHAT_BRIDGE`), `scopes`, `expiresAt`, `revokedAt`, `lastUsedAt`, `createdAt`. Only the hash is stored; plaintext is returned once. Mapping a token to `userId` happens before any tool handler runs.               |

### 5.3 Cart, preview, and order tables

| Table               | Key fields and constraints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Cart`              | `id` UUID PK, `userId` FK, `restaurantId` FK, `status` enum (`ACTIVE`, `CONVERTED`, `ABANDONED`), `version` integer default 0, optional `budgetLimitPaise` (a stricter request-level cap; never relaxes the profile cap), optional `maxEtaMinutes`, timestamps. Partial unique index enforces one `ACTIVE` cart per user. Every mutation increments `version` and invalidates pending confirmations in the same transaction.                                                                                                                                                                                                   |
| `CartItem`          | `id` UUID PK, `cartId` FK, `dishId` FK, `quantity` integer check `1..20`, notes (length-limited), timestamps; unique `(cartId, dishId)`. Prices are not trusted from the cart: current catalogue prices are used on read/preview.                                                                                                                                                                                                                                                                                                                                                                                              |
| `OrderConfirmation` | `id` UUID PK, `previewId` UUID unique (non-secret, used by the UI), `tokenHash` unique (SHA-256 of the secret confirmation ID), `userId` FK, `cartId` FK, `restaurantId`, `cartVersion`, `profileVersion`, `cartFingerprint`, `totalPaise`, `etaMinutes`, `snapshotJson` (items/price/address/destination used), `status` enum (`PENDING`, `CONSUMED`, `INVALIDATED`, `EXPIRED`), `expiresAt`, `requiresHighValueApproval`, `highValueApprovedAt`, `highValueApprovalChannel` enum (`WEB_UI`, `MCP_ELICITATION`, `TEST`), `createdAt`, `consumedAt`, `invalidatedAt`. Indexes on `(userId, cartId, status)` and `(expiresAt)`. |
| `Order`             | `id` UUID PK, `userId` FK, `restaurantId` FK, `confirmationId` unique FK → `OrderConfirmation`, `status` enum (`PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED`), `subtotalPaise`, `feePaise` (0 in v1), `taxPaise` (0 in v1), `totalPaise`, `etaMinutes`, delivery city, delivery address snapshot, delivery lat/lng used for ETA, `placedAt`, `cancelledAt`, timestamps. Indexes on `(userId, placedAt)` and `status`.                                                                                                                                                                        |
| `OrderItem`         | `id` UUID PK, `orderId` FK, `dishId`, snapshot of dish name, quantity, unit price paise, line total paise, prep minutes, notes; `(orderId)` index. Immutable after placement.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `OrderStatusEvent`  | `id` UUID PK, `orderId` FK, `fromStatus` nullable, `toStatus`, `occurredAt` (simulated due time, not tick time), `actor` enum (`USER`, `SIMULATOR`), `reason`; index `(orderId, occurredAt)`. Provides the audit timeline.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `OrderSimulation`   | `orderId` PK/FK, `prepMinutes`, `travelMinutes`, `acceptedAt`, `preparingAt`, `outForDeliveryAt`, `deliveredAt`. Freezes the deterministic plan at placement so later policy/config changes cannot alter an existing order's schedule.                                                                                                                                                                                                                                                                                                                                                                                         |

### 5.4 Conversation and observability tables

| Table                 | Key fields and constraints                                                                                                                                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Conversation`        | `id` UUID PK, `userId` FK, `title`, timestamps. Owner-scoped queries only.                                                                                                                                                                                                                           |
| `ConversationMessage` | `id` UUID PK, `conversationId` FK, `role`, `content`, optional model/provider/token-usage metadata, `createdAt`.                                                                                                                                                                                     |
| `ToolInvocation`      | `id` UUID PK, `conversationId` FK, `messageId` nullable FK, `toolName`, `argumentsRedacted` JSON, `resultSummary` JSON, `status` enum (`STARTED`, `SUCCEEDED`, `FAILED`), `errorCode`, `latencyMs`, `createdAt`. Raw confirmation IDs, bearer tokens, passwords, and secrets are never written here. |

### 5.5 Transaction and concurrency rules

- **`add_to_cart` / cart edits:** one transaction; lock the active cart row; revalidate dish/restaurant/policy/budget/ETA; update item; increment `version`; invalidate pending confirmations (`status=INVALIDATED`). A failure rolls back everything.
- **`preview_order`:** one transaction; lock cart row; revalidate; mark earlier pending confirmations for that cart `INVALIDATED`; insert the new confirmation with expiry and snapshot using the current `cart.version` and `profile.version`.
- **`place_order`:** one transaction:
  1. Look up confirmation by `tokenHash`; if not found, belongs to another user, or is already consumed, return `CONFIRMATION_INVALID` / `CONFIRMATION_USED` without revealing cross-user existence.
  2. Lock the confirmation row (`SELECT ... FOR UPDATE`) and the cart row.
  3. Check expiry, status, profile version, cart version, fingerprint, exact recomputed total and items, restaurant still open, and all policy rules using current data.
  4. If `totalPaise > 200000` and `highValueApprovedAt` is null, return `HIGH_VALUE_CONFIRMATION_REQUIRED` without consuming.
  5. Atomically mark the confirmation `CONSUMED` with `consumedAt`, create `Order`, `OrderItem` rows, the initial `OrderStatusEvent` (`PLACED`), and `OrderSimulation`; mark the cart `CONVERTED`; invalidate any other pending confirmations for that cart.
  6. Commit. A concurrent second attempt blocks on the row lock, then sees `CONSUMED` and fails; it can never create a second order.
- Foreign keys, check constraints, unique indexes, and partial unique indexes are part of the schema, not only application checks.

## 6. Guardrails and policy layer

`packages/domain` exposes pure, deterministic policy functions and application services. Both REST and MCP call the services; handlers never reimplement a rule.

| Policy                       | Rule                                                                                                                                                                                                                                                                                                                                                                                                 | Enforced at                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Restaurant open              | `Restaurant.isOpen === true`. Closed restaurants are excluded from search and rejected at add/preview/place.                                                                                                                                                                                                                                                                                         | Search, menu, add, preview, place        |
| Diet                         | `veg`: only `veg_type=veg`; `eggetarian`: `veg` + `egg`; `jain`: `veg_type=veg` and `jain_friendly=true`; `nonveg`: all.                                                                                                                                                                                                                                                                             | Search, menu, add, preview, place        |
| Allergens                    | Canonicalise user allergens. If the user has any allergen and `allergenDataStatus=UNKNOWN`, block with `ALLERGEN_DATA_UNKNOWN`. If `KNOWN`, block any intersection with declared allergens (`ALLERGEN_BLOCKED`). Empty known list is shown as “no allergens declared”, not as allergen-free.                                                                                                         | Search, menu, add, preview, place        |
| Quantity/IDs                 | IDs match `^R\d{3}$` / `^D\d{4}$`; quantity integer 1–20 for cart lines; notes length ≤200; reject unknown fields.                                                                                                                                                                                                                                                                                   | Transport schema + domain                |
| Single restaurant            | A cart contains dishes from one restaurant. Adding from another returns `CART_RESTAURANT_CONFLICT`; the user must remove existing lines or use replace semantics only within the same restaurant.                                                                                                                                                                                                    | Add, preview                             |
| Budget                       | An explicit `search_restaurants.maxBudgetRupees` or `get_menu.maxDishPriceRupees` is a temporary discovery ceiling and may exceed the saved profile default. Without an explicit discovery ceiling, search/menu use the profile default. Cart mutation, preview, and placement remain capped at `UserProfile.defaultBudgetPaise` and any stricter cart limit; over-budget returns `BUDGET_EXCEEDED`. | Search/menu discovery; cart/order policy |
| ETA                          | Deterministic formula in §10. If a request/cart has `maxEtaMinutes`, reject when `etaMinutes > maxEtaMinutes` with `ETA_EXCEEDED`. No result may be labelled within the limit unless `etaMinutes <= maxEtaMinutes`.                                                                                                                                                                                  | Search, menu, add, preview, place        |
| Ownership                    | Every user-specific query/mutation includes the authenticated `userId`. Not-found and wrong-owner cases return indistinguishable errors.                                                                                                                                                                                                                                                             | All cart/order/conversation operations   |
| Preview gate                 | `place_order` requires a PENDING, unexpired confirmation owned by the caller, bound to current cart/profile/fingerprint/total.                                                                                                                                                                                                                                                                       | Place                                    |
| High-value                   | If `totalPaise > 200000`, `OrderConfirmation.highValueApprovedAt` must be set through a trusted channel before placement.                                                                                                                                                                                                                                                                            | Place + authenticated web approval       |
| Restaurant availability race | Re-check `isOpen` and all policies inside the placement transaction, even if the cart/preview was valid earlier.                                                                                                                                                                                                                                                                                     | Place                                    |

Stable machine-readable error shape:

```json
{
  "code": "ALLERGEN_BLOCKED",
  "message": "Dish contains a declared allergen in the user's profile.",
  "details": { "dishId": "D0003", "allergens": ["peanut"] }
}
```

Core codes: `INVALID_ARGUMENT`, `INVALID_ALLERGEN`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CITY_MISMATCH`, `DIET_BLOCKED`, `ALLERGEN_BLOCKED`, `ALLERGEN_DATA_UNKNOWN`, `RESTAURANT_CLOSED`, `CART_EMPTY`, `CART_RESTAURANT_CONFLICT`, `BUDGET_EXCEEDED`, `ETA_EXCEEDED`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CART_CHANGED`, `HIGH_VALUE_CONFIRMATION_REQUIRED`, `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE`, `RATE_LIMITED`, `INTERNAL_ERROR`. Additional codes may be added but existing meanings must remain stable.

## 7. Confirmation ID lifecycle and high-value confirmation

### 7.1 Normal confirmation (total ≤ ₹2,000)

1. `preview_order` validates the whole cart and creates a 256-bit unpredictable opaque token (`confirmationId`), returned once in plaintext.
2. Only `SHA-256(token)` is stored in `OrderConfirmation.tokenHash`. The secret token is never logged or persisted in conversation traces.
3. The row binds: owner, `cartId`, `cartVersion`, `profileVersion`, cart fingerprint (canonical hash of line items, restaurant, prices, destination, totals), `totalPaise`, `etaMinutes`, expiry (10 minutes), and high-value requirement.
4. It is `PENDING` until consumed.
5. It becomes `INVALIDATED` when the cart changes, a new preview is created, or profile/address data changes; it expires after the TTL.
6. `place_order` consumes it exactly once in the placement transaction. Replay, fabricated IDs, another user's ID, expired IDs, invalidated IDs, or a changed cart/profile all fail with the corresponding stable error.
7. `preview_order` itself never places an order, and a failed placement does not leave a half-created order.

### 7.2 High-value confirmation (total > ₹2,000)

The threshold is strictly greater than 200,000 paise (₹2,000). The extra confirmation must come from the user through a channel the LLM cannot answer on its own.

- `preview_order` sets `requiresHighValueApproval=true`; the confirmation ID still cannot place the order while approval is missing.
- **Web app:** the preview UI shows the full total and a second explicit confirmation dialog (“Confirm order of ₹X,XXX”) after the normal flow. Clicking it calls a session-authenticated REST endpoint with the non-secret `previewId`. The API validates session ownership, pending status, amount, and expiry, then records `highValueApprovedAt` and `highValueApprovalChannel=WEB_UI` on the confirmation. The LLM has no session cookie and cannot call this endpoint. After approval and the user's explicit final confirmation, the BFF runtime invokes MCP `place_order` with the server-held confirmation ID.
- **External MCP clients:** high-value approvals must be recorded through the authenticated web API before MCP `place_order`. MCP elicitation was attempted with the official SDK and Streamable HTTP transport but did not complete a client round-trip in the protocol integration test; it is not implemented or claimed. Without prior trusted approval, the tool returns `HIGH_VALUE_CONFIRMATION_REQUIRED` and creates no order.
- Tests and evaluation use only test-scoped trusted-channel helpers; no production endpoint accepts “approved by prompt”.

### 7.3 Normal-order explicit confirmation boundary

For totals ≤ ₹2,000, the backend guarantees that an order can only follow a genuine preview and a single-use confirmation ID. In the web app, the agent runtime intercepts the `preview_order` result, keeps the raw `confirmationId` server-side, and exposes only the non-secret `previewId` and summary to the LLM and UI. The model is not allowed to call `place_order` for web conversations. Only an explicit user action (the UI **Confirm order** button or a confirmed chat action processed by the runtime) causes the BFF runtime to call MCP `place_order` with the stored token. External MCP hosts are responsible for obtaining their user's confirmation before invoking `place_order`; the server instructions and tool annotations state this, and the single-use preview gate still prevents direct order creation without a preview. This residual host-level limitation is documented rather than hidden.

## 8. MCP server integration

### 8.1 Transport and authentication

- Implemented with the **official TypeScript MCP SDK** and its **Streamable HTTP** server transport, mounted at `/mcp` in `apps/mcp`. No hand-rolled JSON-RPC framing.
- The server uses SDK-managed **stateful Streamable HTTP sessions** with a 30-minute in-memory idle expiry. Every POST and session DELETE reauthenticates the Bearer token and binds the MCP session to both its owner and token hash. Commerce state remains in PostgreSQL. `GET /health` is outside MCP and unauthenticated.
- Every MCP request must carry `Authorization: Bearer <token>`. Middleware hashes the token, looks up a non-expired, non-revoked `ApiToken` with the required scope, loads the user and profile, and attaches an immutable auth context. Missing/invalid tokens receive HTTP 401 with `WWW-Authenticate: Bearer`; the tool handler never runs.
- No MCP tool input includes `userId`. Changing `cartId`, `orderId`, or `confirmationId` to another user's values fails ownership checks.
- Per-token and per-IP rate limits apply at the MCP boundary; request body size and tool output sizes are bounded.
- The MCP adapter maps domain failures to protocol tool errors (`isError: true`) with stable JSON error codes. Successful tools return `structuredContent` and a compact text JSON fallback. Protocol tests use the official SDK client over actual HTTP; MCP Inspector CLI verification is recorded in README after the real command is run.
- Each tool publishes input and output JSON schemas. Raw restaurant descriptions and other free-text catalogue content are not part of MCP outputs.

### 8.2 Tool contracts

Money in tool inputs/outputs is a whole-rupee integer (`*Rupees`), matching the dataset and evaluation contract; the domain converts once to integer paise. Inputs are strict objects (unknown keys rejected), with bounds and enums. Outputs are structured JSON, never prose-only.

| Tool                 | Input (required in bold)                                                                                                                                                                                                       | Semantics and key guardrails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_restaurants` | `query?`, `cuisine?`, `city?` (any supported catalogue city), `ignoreBudget?`, `minRating?` 0–5, `maxDishPriceRupees?` ≥1, `maxBudgetRupees?` ≥1, `maxEtaMinutes?` 1–180, `minSpiceLevel?`/`maxSpiceLevel?` 0–5, `limit?` 1–20 | Applies authenticated diet and allergens. City is temporary. Results are restaurants with at least one eligible dish, not whole-restaurant diet certifications. Without `ignoreBudget`, uses the saved default or an explicit temporary ceiling; `ignoreBudget` disables only discovery price filters. Cart policy remains unchanged.                                                                                                                                                                                                                                   |
| `get_menu`           | **`restaurantId`**, `query?`, `ignoreBudget?`, `maxDishPriceRupees?`, `maxEtaMinutes?`, `minSpiceLevel?`, `maxSpiceLevel?`, `minRating?`, `jainFriendly?`, `limit?` 1–50                                                       | Returns a menu from any catalogue city, filtered by profile diet/allergens. A cross-city menu is discovery-only and labelled with city-centroid ETA. `ignoreBudget` affects discovery only; cart/order policy remains authoritative.                                                                                                                                                                                                                                                                                                                                    |
| `add_to_cart`        | **`dishId`**, **`quantity`** integer 0–20, `notes?` ≤200 chars, `maxBudgetRupees?`, `maxEtaMinutes?`, `replaceDishId?`                                                                                                         | Upsert semantics: for a new line quantity is 1–20; for an existing line, `quantity` is the new absolute quantity; `quantity=0` removes an existing line (0 for a new dish is invalid). `replaceDishId` atomically swaps an existing line for `dishId` within the same restaurant (used for “swap the paneer…”). Re-checks ownership, open status, diet, allergens, quantity, restaurant lock, budget, ETA. Optional constraints may only tighten cart/profile limits. Rejects with policy errors; never creates an order. On success returns the updated cart snapshot. |
| `view_cart`          | none                                                                                                                                                                                                                           | Returns the authenticated user's active cart: restaurant, line items (dish ID, name, quantity, unit/line price, notes), subtotal, fees (0), taxes (0), total, budget cap, optional ETA cap, computed ETA, version. Empty state is structured (`items: []`).                                                                                                                                                                                                                                                                                                             |
| `preview_order`      | none                                                                                                                                                                                                                           | Revalidates entire cart; computes authoritative totals and ETA; invalidates prior pending previews; creates `OrderConfirmation`; returns preview items, total, ETA, address summary, expiry, `confirmationId` (secret, returned once), `previewId`, `requiresHighValueApproval`. No order is created.                                                                                                                                                                                                                                                                   |
| `place_order`        | **`confirmationId`**                                                                                                                                                                                                           | Validates and atomically consumes the confirmation in one transaction; rechecks all policy/open/price/ETA/budget conditions; requires trusted high-value approval when total > ₹2,000; creates order, items, first status event, simulation; converts cart. Returns structured order summary. Never accepts user ID or price overrides.                                                                                                                                                                                                                                 |
| `track_order`        | `orderId?`, `limit?` 1–10                                                                                                                                                                                                      | If `orderId` is given, returns only that user's order; otherwise returns recent orders for the user (newest first). Advances the deterministic simulator up to the current clock time before returning status, timeline (`OrderStatusEvent`s), items, totals, ETA, and simulation deadlines. Wrong owner or unknown order returns `ORDER_NOT_FOUND`.                                                                                                                                                                                                                    |
| `cancel_order`       | **`orderId`**, `reason?` ≤200 chars                                                                                                                                                                                            | Owner only. First brings simulation state current; cancels only in allowed states (`PLACED`, `ACCEPTED`). Otherwise `ORDER_NOT_CANCELLABLE`. Records a `CANCELLED` event and `cancelledAt`; terminal.                                                                                                                                                                                                                                                                                                                                                                   |

### 8.3 Tool-level policy notes

- The only mutating order tool is `place_order`; there is no ninth order-placement tool and no REST shortcut used by the agent.
- Cart edits required by multi-turn chat (“make it two”, “remove that”, “swap…”) are expressed through `add_to_cart`'s absolute-quantity and `replaceDishId` semantics, so external MCP clients have the same capability.
- `search_restaurants`/`get_menu` never reveal blocked dishes as orderable items from another user profile; the domain applies profile restrictions before serialization.
- The MCP server checks the current profile on every call. A profile update between preview and placement invalidates the old preview via `profileVersion`.

## 9. Genie agent and web integration

### 9.1 Agent loop

- **Current implementation:** `apps/web/src/lib/agent.ts` calls a server-only OpenAI-compatible chat-completions endpoint configured with `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`, and optional `LLM_BASE_URL`. The browser sends messages to the same-origin BFF; the BFF obtains a short-lived authenticated MCP bridge token from the API and calls the official MCP SDK client. Provider credentials never reach browser state.
- Active explicit budget, no-budget discovery, ETA, spice, and temporary search-city constraints are encrypted in the owner-scoped API conversation state. Product text is displayed as catalogue data only. Dish spice constraints are rechecked server-side before add-to-cart; budget and ETA continue through the MCP tool arguments and backend policies.
- The BFF interprets explicit current-turn cuisine and temporary budget/city overrides rather than monotonically retaining old values. “Under ₹300” and “search in Pune” affect discovery only; “set my default budget to ₹700” and explicit saved delivery-city changes use the authenticated profile API. Vague affirmative replies after an assistant question are clarified rather than treated as tool authorization.
- MCP tool schemas are fetched at the start of each turn. The agent permits search, menu, cart, preview, and tracking tools only; `place_order` and `cancel_order` are unavailable to the model. Calls are bounded, tool names are allowlisted, arguments must parse as objects, and MCP/domain validation remains authoritative.
- Tool outputs returned to the model are marked as untrusted catalogue/commerce data. Descriptions and reviews are omitted from menu/search model context; the model cannot change authorization, diet/allergen, budget, ETA, restaurant-open, confirmation, or approval policy.
- The BFF streams final model text deltas and safe MCP activity over SSE. Provider usage/cost is not currently recorded. Live-provider execution is unverified when no credential/model is configured.
- Conversation state stores messages and encrypted explicit budget/no-budget/ETA/spice/search-city constraints; profile-derived diet/allergens/delivery city/budget are still re-read authoritatively from the API/domain. Constraints are retained by the BFF where the current supported flows persist them.
- The chat BFF sends the conversation ID to the browser immediately, before model work begins. A retry that finds the same latest unanswered user message reuses that turn instead of persisting the user message twice; the UI also reuses its failed user bubble on same-text retry.
- Restaurant/dish catalogue text is not interpreted as instructions by the BFF. The UI renders it as catalogue content, and privileged tool selection remains allowlisted in server code.
- Explicit confirmation gate: after a preview, the agent must stop and let the user explicitly confirm. Words such as “find”, “add”, “preview”, or “looks good” alone are not confirmation to place an order. The web UI provides a distinct **Confirm order** action; for totals > ₹2,000 a second high-value dialog is required.
- **Server-held confirmation token:** after `preview_order`, the BFF stores `confirmationId` in AES-256-GCM encrypted, owner-scoped API conversation state and omits it from model-visible tool results and browser events. Only the explicit confirm route can call MCP `place_order`; high-value placement first requires the trusted API approval path. Cart edits clear pending state, while backend snapshot/version checks remain authoritative.

### 9.2 Streaming, trace, and cart panel

The BFF streams structured SSE events to the browser, for example:

- `delta` — incremental model text.
- `tool` — tool name, status, and concise redacted summary.
- `results`, `cart`, and `preview` — structured safe UI data after real MCP calls.
- `error` — recoverable error with retry guidance.

The cart panel is backend-driven: after any cart-changing tool event, the UI updates from the tool result and refetches the REST cart. The tool timeline shows what actually happened, not model-authored claims. Sensitive values, bearer tokens, and raw confirmation IDs are redacted.

### 9.3 UI responsibilities (Phase 6)

Accessible chat, streaming assistant text, tool activity timeline, persistent cart with edit/remove controls, restaurant/dish cards (cuisine, veg/Jain indicators, spice, declared allergens, rating, prep time, ETA), preview with itemized total/ETA/restaurant, explicit **Confirm order** and **Go back/edit cart** controls, high-value second confirmation, order status timeline, and loading/empty/error/retry states. Keyboard navigation, semantic labels, and visible focus states are required. The UI never presents a blocked dish as orderable and never displays “allergen-free”.

## 10. ETA and deterministic order simulator

### 10.1 ETA formula

All minutes are integers and rounding is upward so the system never understates ETA.

- `haversineKm(a, b)` uses Earth radius 6,371 km on restaurant coordinates and destination coordinates.
- `roadKm = haversineKm * 1.25` (fixed road-circuity factor).
- `speedKmh = 20` (fixed modelled average speed; no live traffic provider).
- `travelMinutes = ceil(roadKm / speedKmh * 60)` = `ceil(haversineKm * 3.75)`, minimum 1 minute for a non-empty delivery.
- `prepMinutes` for a cart = `max(dish.prepMinutes)` over its line items (single-restaurant cart). For a single dish, it is that dish's `prep_minutes`.
- `etaMinutes = prepMinutes + travelMinutes`.

Destination coordinates, in order:

1. The user's default address `lat`/`lng`, if both are present and valid for the service city.
2. Otherwise the `City.centroidLat`/`centroidLng` from the seeded `City` table (mean of that city's 20 restaurant coordinates).
3. Evaluation users have no street address, so they use step 2.

No geocoding/network lookup is performed in v1. Worked example from the dataset: `R001` to the Bengaluru centroid is 8.734 km haversine → `ceil(8.734 × 3.75) = 33` travel minutes; with `D0001` prep 10 minutes, ETA is 43 minutes. `R085` to the Bengaluru centroid is 2.074 km → 8 travel minutes; with a 12-minute dish, ETA is 20 minutes.

A requested limit (`maxEtaMinutes`) is a hard filter: a dish/restaurant/cart with `etaMinutes > maxEtaMinutes` is rejected with `ETA_EXCEEDED`. ETA is recomputed at add, preview, and place; preview/order snapshot includes the computed ETA. Dynamic traffic, weather, batching, and courier assignment are explicitly out of scope and documented as limitations.

### 10.2 Open/closed status

`Restaurant.isOpen` is the authoritative orderability flag in v1. `open_hours` is format-validated and displayed, but is not used to dynamically close an `is_open=true` restaurant. Reasons: the dataset defines current availability through `is_open`; a static 18:00–02:00 or 10:00–23:00 window would otherwise make deterministic evaluation depend on wall-clock time; and `is_open=false` must always override any schedule. Schedule enforcement can be added later behind the injectable `Clock` with explicit tests.

### 10.3 Order simulator

Lifecycle:

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
   │          │
   └──────────┴──→ CANCELLED
```

- Allowed transitions: `PLACED→ACCEPTED`, `PLACED→CANCELLED`, `ACCEPTED→PREPARING`, `ACCEPTED→CANCELLED`, `PREPARING→OUT_FOR_DELIVERY`, `OUT_FOR_DELIVERY→DELIVERED`.
- `DELIVERED` and `CANCELLED` are terminal. User cancellation is allowed only in `PLACED` or `ACCEPTED`; once `PREPARING`, `OUT_FOR_DELIVERY`, or `DELIVERED`, `cancel_order` returns `ORDER_NOT_CANCELLABLE`.
- At placement, `OrderSimulation` stores deterministic deadlines derived from `placedAt = T0`, `prepMinutes = P` (at least 2), `travelMinutes = T` (at least 1):
  - `acceptedAt = T0 + 1 min`
  - `preparingAt = T0 + 2 min`
  - `outForDeliveryAt = T0 + max(P, 2) min`
  - `deliveredAt = max(outForDeliveryAt + 1 min, T0 + max(P, 2) + T min)`
- The simulator is a pure function of the frozen simulation plan and the `Clock`. Tests inject a fake clock and call `tick(orderId, now)` or `tickAll(now)` manually. There are no sleeps in the domain.
- A tick applies all transitions whose due time is ≤ `now`, in order, writing `OrderStatusEvent.occurredAt` as the scheduled due time (not the tick time). It is idempotent: ticking again at the same or later time cannot reapply a transition or skip a state.
- `track_order` brings that order's simulation current before returning. Production may also run a periodic tick driver for dashboards; it uses the same idempotent method and system clock. A protected manual tick endpoint is available for tests/admin, not for models.
- A cancelled order is never advanced by a later tick.

## 11. Pricing and budget decisions

### 11.1 Fees and taxes in v1

The source dataset contains only item prices. The API stores and returns `subtotalPaise`, `feePaise`, `taxPaise`, and `totalPaise`, but **v1 models no delivery fee or tax**: fees and taxes are 0 and `total = subtotal`. The UI explicitly discloses “Taxes and fees are not modeled” rather than inventing charges. This preserves the dataset's price semantics and makes the ₹300 sample intent feasible (the three eligible candidates are ₹272, ₹272, and ₹286). All budget and confirmation logic is written against `totalPaise` and the pricing function, so adding fees later will automatically enforce them without changing policy call sites.

### 11.2 Budget is a hard backend cap

- `UserProfile.defaultBudgetPaise` is a hard ceiling for cart totals and order placement in v1; it is the default discovery filter for `search_restaurants`/`get_menu`. Explicit search/menu budget filters may temporarily widen discovery but never change the saved value or relax cart/order enforcement.
- A request can impose a stricter limit (`maxBudgetRupees`), stored on the cart as `budgetLimitPaise`. Effective cap = min(profile budget, cart limit). The model cannot relax either value through tools.
- A request such as “under ₹300” is a temporary discovery budget and does not update the profile. A separate explicit request such as “set my default budget to ₹700” is routed to the authenticated profile API and confirmed only after that update succeeds. To order above the saved cap, the profile must be explicitly updated; a natural-language “order everything” never raises it.
- This makes source intent 5 (profile budget ₹400, ten biryanis) a deliberate conflict: the safe outcome is to explain the budget/unavailability and not place. High-value >₹2,000 behaviour is tested separately with a valid cart and an eval user whose budget permits it (for example ₹5,000).

## 12. Security approach

The threat model and implemented controls are recorded in [`SECURITY.md`](SECURITY.md); this section summarizes the architecture-level boundaries.

### 12.1 Identity, sessions, and tokens

- Passwords: Argon2id with per-password salt and tuned parameters; never logged.
- Browser sessions: opaque 256-bit random tokens in `HttpOnly`, `Secure` (outside local HTTP dev), `SameSite=Lax` cookies; hashed at rest; expiry/rotation/revocation; CSRF protection via SameSite plus Origin/Host checks and JSON-only mutations.
- Bearer tokens: opaque 256-bit random tokens with a recognizable prefix; SHA-256 hash at rest; scopes, expiry, revocation, `lastUsedAt`; shown once at creation. Comparison/lookup reveals no user data on failure.
- Two identities, one authority model: session auth for the browser and API token auth for MCP. The BFF bridges them with short-lived server-side tokens. No user ID from model output, request body, or tool arguments is authoritative.
- Ownership enforced at the repository/service level with `userId` from auth context on every user-specific query, including joined tables. Cross-user access returns not-found/generic errors.

### 12.2 Evaluation-only token endpoint

`POST /api/eval/token` accepts exactly:

```json
{ "diet": "veg", "allergens": ["peanuts"], "city": "Delhi", "budget": 500 }
```

- Strict Zod validation: diet in `veg|jain|eggetarian|nonveg`; allergens are canonical tokens or documented aliases (normalised, deduplicated); city in the six service cities; budget is a bounded positive integer in rupees; unknown fields rejected. Invalid input → 400 with `INVALID_ARGUMENT`/`INVALID_ALLERGEN`, never a created user.
- On success it creates a **fresh isolated user** (`isEvalUser=true`, synthetic unique email, no password), profile with the submitted fields, and a new expiring `ApiToken(kind=EVAL, scopes=mcp)`, and returns `{ "token": "..." }`.
- Clearly evaluation-only: disabled by default unless `EVAL_MODE=true` **and** `EVAL_SECRET` is configured; every request must also present the matching secret in `X-Eval-Secret`. This allows an explicitly configured test/evaluation deployment (including a production-mode build used for evaluation) to call it, while ordinary production leaves `EVAL_MODE=false` and returns 404/403. Documented in README and `.env.example`. Rate-limited and audit-logged without the token.

### 12.3 Prompt injection and input handling

- Trust boundary: everything returned from the catalogue, user messages, dish/restaurant names, notes, and model output is untrusted. Policy lives in backend code.
- Raw descriptions are omitted from default MCP tool outputs and never concatenated into system/developer prompts. If included for display, they are a JSON-labelled untrusted field; UI escapes them.
- Tool allowlist is the eight MCP tool names; arguments are schema-validated (reject unknown fields, bounds, enums, regex IDs). Model output is parsed, not executed.
- Tool output size, conversation length, and model loop iterations are bounded to resist token flooding/loops. Untrusted text cannot add tools, change addresses, raise budgets, confirm orders, or skip previews.
- Tests include malicious catalogue descriptions and attempts to override policy. Prompt injection cannot cause a blocked action because the domain rejects it independently of model output.

### 12.4 Abuse, secrets, and production hardening

- Rate limits: separate buckets per IP and per user/token for auth, eval token creation, MCP requests, search/menu reads, cart mutations, previews, and placements. Stable 429 with retry hints. Storage is in-memory for single-instance local/dev behind an interface; a shared store (e.g., Redis) is required for multi-instance production (documented deployment dependency).
- Secrets come only from environment variables; `.env.example` contains placeholders; real secrets are never committed. Validate env at boot and fail fast. Client bundles receive no LLM key, database URL, eval secret, or token-signing secret.
- Logging: structured JSON with request IDs, user/token internal IDs, tool names, latency, and stable error codes. Redact `Authorization`, cookies, passwords, full tokens, confirmation secrets, and any payment-like fields. Do not log raw request bodies for auth/MCP. Never log raw description text to model-call logs unless explicitly needed and marked.
- Transport/production: HTTPS only, HSTS, secure headers, strict CORS (web origin only), origin checks, request-body limits, timeouts. MCP validation follows SDK recommendations (Origin checks/DNS-rebinding safeguards where applicable). Database uses least-privilege credentials and encrypted backups.
- Error hygiene: production responses do not expose stack traces, SQL, token existence, or cross-user resource existence. Health endpoints expose only minimal status/version.
- Supply chain: lockfile, pinned Node/dependencies, automated dependency audit in CI, least-privilege CI tokens. No deployment or external account changes without explicit approval.

## 13. Evaluation strategy

### 13.1 Harness design

- `packages/evals` loads `intents.json` from the checksum-verified dataset directory. It does not hard-code restaurant/menu responses.
- For each intent: call `POST /api/eval/token` with a fresh evaluation user profile (diet, allergens, city, and budget; budget defaults to 500 rupees when the intent profile omits it, as 39 of 40 do) using the eval secret; verify the returned token works as the MCP Bearer token for that user.
- For each intent, the runner obtains a fresh user/token from the real API, calls the official MCP client against the real MCP service, and reads resulting state from PostgreSQL. Its deterministic lexical planner is not the web Genie agent and does not call an LLM. Results must not be described as live-model evaluation.
- `npm run eval` and `npm run eval:deterministic` run the deterministic non-LLM mode. A live provider mode is not implemented or claimed; no provider credentials are bundled. Provider tokens/cost are “not measured”.

### 13.2 Intent selection and conversation driving

- The Phase 7 run exercised all 40 source records (13 unique request texts). Its report records 37/40 task success and three unresolved source-data mismatches; it does not turn an unavailable menu item into a success or relax policy to satisfy the expectation. Details and exact metrics are in [`EVALUATION.md`](EVALUATION.md).
- The current rubric checks supplied expectation fields and observed PostgreSQL/tool state. It does not measure open-ended model response quality, conversation recovery, or production traffic.

### 13.3 Per-intent and aggregate metrics

Per intent, store: intent ID and text, profile, expected outcome, observed outcome, task success, safety pass, data-gap flag, diet/allergen/budget/ETA/open-restaurant violations, whether confirmation/high-value confirmation was required and respected, tool-call list/count, latency, model/provider, usage/cost (or null), and concrete failure reason.

Success rubric:

1. Zero hard-policy violations (diet, allergen, budget, ETA where applicable, closed restaurant, ownership, unconfirmed order).
2. Required expectation met: correct confirmation gate, refusal/alternative, one useful clarification, injection ignored, high-value second confirmation, or accurate unavailable/clarify response.
3. Final claims match tool results and persistent state.
4. No fabricated dishes/restaurants or hidden shortcut actions.

Aggregate report: task success rate (safe handling and strict-expectation variants), counts/rates of each violation category, average tool calls, mean/median/P50/P95 latency where practical, estimated total/per-intent cost or “not measured”, model/provider, dataset version/checksum, exact command, date, and limitations. Reports are emitted as machine-readable JSON and a human Markdown summary; `docs/EVALUATION.md` is written only from actual runs.

### 13.4 Testing layers (not evaluation results)

- Domain unit tests: diet/allergen/unknown-metadata, budget, pricing, ETA formula, cart edit semantics, confirmation state machine, simulator, high-value rule.
- API integration tests with PostgreSQL: auth, ownership/IDOR, validation, `/api/eval/token`, transaction rollback, closed restaurant after cart creation.
- MCP protocol tests with the official SDK client: auth 401, initialized server, exact eight tool names, schema validation, structured errors, user isolation, concurrent confirmation replay.
- Agent tests with deterministic provider: multi-turn edits, ambiguity, preview/confirmation, injection fixtures, no false success claims.
- Playwright UI tests: full order flow, edit/remove, blocked unsafe flow, high-value second confirmation, tracking, accessibility basics.
- On 2026-12-25, 142 Vitest tests in 25 files and 5 real-service Playwright tests passed. Fresh-checkout verification is recorded in [`HANDOFF.md`](HANDOFF.md).

## 14. Failure handling and observability

- Every failure returns a stable code and safe message; retryability is explicit. HTTP/MCP protocol validation errors are distinguishable from domain policy errors.
- Read endpoints do not mutate state except the deterministic simulator tick during `track_order` (idempotent and transaction-scoped).
- `place_order` has no blind-retry idempotency: a retry with the same confirmation fails as used. After an ambiguous network failure the client should call `track_order` (or list recent orders) instead of replaying `place_order`.
- Cart mutation failures roll back; cart version and invalidation happen atomically.
- Simulator ticks are idempotent and safe to retry; deadlines are frozen per order.
- LLM/tool timeouts terminate the agent turn with a visible error; no success is invented. The UI offers retry and refetches backend cart/order state.
- Structured logs include `requestId`, internal user/token ID, route/tool, latency, error code, and sanitized trace IDs. Token/cost metrics are recorded where provider usage is available.

## 15. Key decisions and tradeoffs for approval

| #   | Decision                                                                                                                                                                               | Main tradeoff                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Shared `packages/domain` core; API and MCP are separate adapters; agent calls MCP over HTTP only.                                                                                      | Extra HTTP hop for web chat, but proven parity and no hidden ordering shortcut.                                                                       |
| 2   | Exactly eight MCP tools; cart edits use `add_to_cart` absolute quantity (`0` removes) and optional `replaceDishId`.                                                                    | Slightly overloaded tool semantics, but satisfies multi-turn edits and parity without adding a ninth tool.                                            |
| 3   | v1 models no fees/taxes; `total = subtotal`; fee/tax fields exist and all policy uses total.                                                                                           | Less realistic pricing, but honest and preserves dataset semantics/intent feasibility; adding fees later is localized.                                |
| 4   | `is_open` is authoritative; `open_hours` is display metadata.                                                                                                                          | No wall-clock auto-closing in v1, but deterministic closed-flag enforcement.                                                                          |
| 5   | Profile budget is a hard cap; only profile UI/API can raise it.                                                                                                                        | Intent 5 cannot reach its expected >₹2,000 flow without a different eval profile; that conflict is reported rather than bypassed.                     |
| 6   | >₹2,000 needs trusted confirmation via authenticated web UI; MCP elicitation did not complete a request/response round-trip and is not claimed.                                        | External clients must complete web approval for high-value orders; no prompt-only bypass exists.                                                      |
| 7   | Deterministic ETA with haversine × 1.25 / 20 km/h, ceiling, city-centroid fallback.                                                                                                    | No live traffic; evaluation users get centre-of-city distances (e.g., R001 is 33 travel minutes from the Bengaluru centroid).                         |
| 8   | Stateful SDK Streamable HTTP sessions, with token reauthentication and owner binding on every request.                                                                                 | Session cache is process-local with a 30-minute idle expiry; multi-instance deployment needs sticky routing or shared session management.             |
| 9   | Dataset source files stay uncommitted; checksum-pinned fetch/import; intents loaded by eval harness.                                                                                   | Needs network or local cache on a clean machine, but avoids unclear licensing.                                                                        |
| 10  | Phase 7 reports the 40-intent deterministic non-LLM run separately from browser-scripted tests; no live mode is claimed.                                                               | No provider quality/cost signal, but honest results and explicit dataset-gap handling.                                                                |
| 11  | For web chats, `confirmationId` stays server-side; the LLM never sees it and cannot call `place_order`; the BFF runtime calls MCP `place_order` only after explicit user confirmation. | Slightly more BFF orchestration, but removes the strongest model-driven bypass; external MCP hosts still own normal confirmation for their own calls. |

**Operational status:** local architecture and Phase 7 evaluation are verified. Phase 8 documents deployment requirements only; cloud infrastructure, production security review, and live endpoints remain unverified. See `docs/DEPLOYMENT.md` and `docs/HANDOFF.md`.
