# Twiggy Genie — Development Plan

**Phase:** Phase 8 clean-checkout reproducibility and handoff verified; public deployment gate remains unmet

**Date:** 2026-12-25
**Status:** Phases 2–7 are implemented and locally validated with deterministic tests. Phase 8 clean-checkout local setup/import/migrations/service startup and handoff checks passed. No cloud deployment was authorized or performed; production/public endpoint readiness remains unverified and the public MCP HTTPS criterion is unmet. Phase 7's 40-intent run is deterministic non-LLM and does not measure live-model quality.

Related documents: `docs/ARCHITECTURE.md` (system design and decisions), `docs/DATA_DICTIONARY.md` (source inspection and normalization).

## 1. Phase 0 completion record

### 1.1 Completed work

- Read `AGENTS.md` completely before any other action.
- Inspected the repository and Git status.
- Downloaded the dataset archive from the URL in `AGENTS.md` and verified extraction:
  - `data/source/twiggy_genie_v1.zip`
  - `data/source/twiggy_genie_v1/` (README, JSON, CSV, intents)
- Read the dataset README and inspected every JSON/CSV schema and all 40 sample intents.
- Validated counts, IDs, field types, nulls, enums, ranges, JSON/CSV parity, cuisine/city gaps, allergen metadata, and prompt-injection text.
- Created:
  - `docs/ARCHITECTURE.md`
  - `docs/DATA_DICTIONARY.md`
  - `docs/DEVELOPMENT_PLAN.md`
- Added no application code and started no frontend or backend implementation, as instructed.

### 1.2 Repository facts and one setup risk

- Project directory: `/Users/aarzootyagi/Desktop/TwiggyGenie`
- Before this phase the directory contained only `AGENTS.md`; there were no commits, no `package.json`, no app code, no CI, and no database migrations.
- **Git-root caution:** the current Git repository root is `/Users/aarzootyagi/Desktop`, and `TwiggyGenie/` is an untracked subdirectory inside a much larger working tree that contains unrelated personal files. Phase 1 must establish a dedicated repository boundary for Twiggy Genie (or otherwise agree the layout) before any commit. No existing Git history, files outside the project, or remotes were changed in Phase 0.
- Dataset source files are present locally for development but should not be committed (the archive contains no license file). The planned importer fetches/verifies them by checksum; the source tree will be ignored by Git in Phase 1.
- The dataset archive checksum and file details are recorded in `docs/DATA_DICTIONARY.md` §1.

### 1.3 Key Phase 0 findings that affect development

| Finding                                                                                                                   | Consequence for the plan                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 120 restaurants, 3,000 dishes, 25 dishes per restaurant; JSON and CSV are exactly consistent                              | Importer must assert these counts/parity and fail closed on mismatch.                                                                                        |
| All source fields are present and valid; IDs are contiguous (`R001`–`R120`, `D0001`–`D3000`)                              | Keep source IDs as primary keys; schema validation is still mandatory for future imports.                                                                    |
| `spice_level` includes `0` despite the README saying 1–5                                                                  | Constraint is 0–5; 0 = neutral; tool filters use explicit numeric bounds.                                                                                    |
| 8 restaurant descriptions contain prompt injection; 40 distinct descriptions across 120 rows                              | Treat all catalogue text as untrusted; exclude descriptions from default LLM tool results; add adversarial fixtures regardless.                              |
| Allergen metadata is complete now, but the guardrail requires conservative handling of unknown data                       | Store `allergenDataStatus`; unit/integration tests must insert `UNKNOWN` fixture dishes and prove they are blocked for allergic users.                       |
| Cuisine availability is uneven by city; some sample intents are literally impossible                                      | Do not hard-code or fabricate menu answers. Evaluation must distinguish unavailable-request safe handling from strict success.                               |
| Intent 5 conflicts with itself: Pune has no Biryani/paneer biryani, and profile budget ₹400 cannot support a >₹2,000 cart | Budget is a hard cap; test >₹2,000 confirmation separately with a sufficient eval budget and valid cart.                                                     |
| Intent 6 names a nonexistent “Spice House 7”                                                                              | Agent must clarify/report not found, not guess. Add a separate injection test that exposes malicious descriptions.                                           |
| Chinese restaurants: all 375 Chinese dishes declare soy; several cities have no Chinese restaurant                        | Chinese + soy-allergy requests must always resolve safely (refusal/alternative).                                                                             |
| No fees/taxes in source; adding arbitrary fees removes all candidates for intent 1 under ₹300                             | v1 models zero fees/taxes, discloses that, and computes budget against total; pricing is structured for later fee addition.                                  |
| 6 cities, 20 restaurants each, coordinates only for restaurants                                                           | Seed city centroids from restaurant means; deterministic fallback location for eval users and coordinate-less addresses.                                     |
| Intents: 40 records, only 13 unique texts, no `eggetarian` intent, only intent 5 has a budget                             | Evaluation needs a default budget (500 rupees) for omitted profiles and additional coverage fixtures for eggetarian/high-value/unknown-allergen/concurrency. |

Full detail is in `docs/DATA_DICTIONARY.md` and `docs/ARCHITECTURE.md`.

## 2. Delivery phases at a glance

| Phase | Name                       | Primary outcome                                                      | Exit gate                                                                                      |
| ----- | -------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 0     | Reconnaissance and design  | Verified data understanding; architecture and plan docs              | Complete                                                                                       |
| 1     | Foundation                 | Runnable monorepo, tooling, PostgreSQL, Prisma baseline, CI          | Complete                                                                                       |
| 2     | Import and commerce domain | Dataset imported; pure domain/policy implemented and tested          | Complete; see Phase 2 completion evidence below                                                |
| 3     | Auth and REST API          | Signup/login/sessions/profiles, REST commerce, eval token            | API integration/ownership/validation tests pass                                                |
| 4     | MCP server                 | Eight exact tools over Streamable HTTP at `/mcp`, Bearer-scoped      | Protocol, ownership, replay, concurrency, high-value tests pass; Inspector + real-client check |
| 5     | Genie agent                | Tool-calling loop over real MCP, state, streaming, guards            | Multi-turn, clarification, injection, confirmation tests pass with deterministic provider      |
| 6     | Web UI                     | Accessible chat, trace, cart, preview, high-value modal, tracking    | Playwright critical flows pass                                                                 |
| 7     | Evaluation and hardening   | ≥25 intents end-to-end with machine-readable reports; security fixes | Evaluation report + regression tests; honest metrics written                                   |
| 8     | Deployment and handoff     | Build/deploy docs; live URLs only if authorized                      | Clean-machine setup verified; handoff checklist completed                                      |

#### Phase 7 completion record

- Added `packages/evals` with reproducible `npm run eval` / `npm run eval:deterministic`, source checksum and dedicated local test-database guards, planner/scoring unit tests, and a machine-readable report at `docs/reports/evaluation-2026-12-25.json`.
- Evaluated all 40 supplied intents through the real local evaluation-token API and authenticated official MCP client/server, with PostgreSQL state inspected independently. Deterministic rubric result: 37/40 (92.5%); zero observed policy violations; 173 MCP tool calls (4.33/intent); end-to-end mean 106.06 ms, p50 103.08 ms, p95 147.68 ms. Provider/model/cost: not measured because no model was called.
- Intents 5, 20, and 34 remain failed. Intent 5 conflicts with its ₹400 profile budget and Pune's lack of Biryani candidates despite expecting a >₹2,000 approval check. Intents 20 and 34 request desserts under ₹150 in cities with no dessert catalogue candidates. Safe refusal is retained; the report does not inflate success or bypass policy.
- Added timeout bounds to official MCP SDK requests. Added a concurrent-first-cart PostgreSQL regression; it revealed and verified a fix for missing serialization before an active cart row exists. The owner user row is now locked before the active-cart lookup.
- Existing API/MCP integration coverage continues to exercise security boundaries including auth, ownership, replay/expiry, high-value approval and prompt-injection catalogue fixtures. Full live-provider behavior remains unverified. Phase 8 local reproducibility passed; public deployment remains unperformed.
- Final local checks passed: 141 Vitest tests in 25 files, all 5 Playwright real-service tests, lint, typecheck, formatting, and production build.

#### Phase 8 local verification record

- Fresh shallow clone of `origin/main` at `c7f6e80`; `npm ci` generated Prisma Client. `.env` was created only in the temporary checkout with fresh random local secrets and was not added to Git.
- Used isolated Compose project/volume and port 55433, not the existing development volume. Applied all 4 migrations to both the development and dedicated test DB; downloaded and verified the catalogue archive; import reported 6 cities, 120 restaurants, 3,000 dishes, 3,133 allergen links, and 0 warnings.
- Started API, MCP, and web from the fresh checkout; all liveness and database-readiness checks returned HTTP 200. Fresh-checkout `npm run eval` worked from the zip-only dataset and reported 37/40.
- Clean-checkout quality gates: lint, format, typecheck, build passed; 142 Vitest tests in 25 files and 5 real-service Playwright tests passed.
- Deployment docs now include architecture, service environment, migration/import operation, backup/restore guidance, readiness/observability, and a preproduction checklist. No public deployment or service URL is claimed.
- **Unmet external/deployment gate:** no publicly reachable MCP HTTPS endpoint or production infrastructure was created, as explicitly prohibited without authorization. Production promotion also remains blocked pending remediation/disposition of 4 high npm audit findings, ESLint peer warnings, the traced Prisma `pg` deprecation warning, production data licensing, and multi-instance state/rate-limit architecture.

Phases are sequential because each builds on the previous exit gate. Phases 4–6 may overlap only after Phase 3 contracts are stable. No phase may be declared complete from documentation alone: each requires actual commands run and tests observed.

## 3. Phase details

### Phase 1 — Foundation

**Objectives:** establish a clean repository boundary and the development substrate without implementing commerce features prematurely.

**Work items**

1. Resolve the Git-root issue with the user-approved boundary (recommended: a dedicated repository rooted at `TwiggyGenie/`; leave unrelated Desktop files untouched).
2. Initialize npm workspaces with strict TypeScript, ESLint, Prettier, and Node version pinning; add root scripts (`dev`, `build`, `lint`, `typecheck`, `test`, later `eval:*`).
3. Add `.gitignore` for `node_modules`, builds, `.env*` (except `.env.example`), test output, and `data/source/`.
4. Create `packages/config`: Zod-validated environment variables, structured logger with redaction, `Clock` interface (`systemClock`, `FakeClock` for tests).
5. Add Docker Compose PostgreSQL (versioned, healthcheck, persistent local volume) plus a test database strategy (separate schema/database or disposable container).
6. Initialize `packages/db` Prisma schema and first migration; keep migration history from the start.
7. Add CI workflow: install, lint, typecheck, unit tests, database-backed tests, build. No deployment steps.
8. Write `.env.example` with placeholders for database, auth, eval mode/secret, MCP URLs, and future LLM provider; no real secrets.
9. Create initial `docs/SECURITY.md` baseline from `ARCHITECTURE.md` §12 (to be expanded during hardening).

**Deliverables:** monorepo workspace skeleton, config/logger/clock packages, Compose file, Prisma baseline, CI workflow, `.env.example`, `.gitignore`, README skeleton.

**Exit gate:** from a clean checkout (with approved repo boundary), `npm install`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and `docker compose up -d db` succeed; database connectivity test passes; CI is green.

**Dependencies/notes:** does not depend on LLM credentials. Do not publish or create a remote repository without explicit authorization.

### Phase 2 — Data import and commerce domain

**Objectives:** import the real dataset reproducibly and implement all backend-enforced commerce policy as pure, tested domain logic.

**Work items**

1. Complete Prisma schema/migrations for all tables and constraints in `ARCHITECTURE.md` §5, including money-in-paise checks, quantity checks, enums, indexes, and partial unique indexes (one active cart per user, one default address per user).
2. Implement seed for the six `City` rows and computed centroids.
3. Implement dataset fetch/verify/import:
   - checksum verification; JSON+CSV parity; schema/range checks; ID preservation;
   - canonical allergen mapping and `UNKNOWN` handling for malformed/missing fields;
   - idempotent transaction; audit output with counts/warnings/unknown count.
4. Implement pure domain layer in `packages/domain`:
   - error taxonomy and result types;
   - restaurant open and city rules;
   - diet, Jain, allergen, and unknown-metadata policies;
   - pricing function (`subtotal`, `fees`, `taxes`, `total`; v1 zero fees/taxes) and hard budget checks;
   - ETA formula, destination coordinate fallback, ceiling rounding;
   - stable DTO/Zod schemas for all REST/MCP operations;
   - cart service (single restaurant, absolute quantity, `quantity=0` removal, atomic replacement, version bump, preview invalidation);
   - preview/confirmation creation and validation rules, high-value policy;
   - order state machine, cancellation rules, deterministic simulator;
   - catalogue search/menu filtering.
5. Repository implementations and integration tests against PostgreSQL.
6. Unit test suites for every policy and state transition, including edge cases and fixtures not present in the dataset (unknown allergen metadata, non-zero modeled fees, stale profile, quantity boundaries, expired confirmation, concurrent use).

**Deliverables:** Prisma migration(s), seed/import script, repository layer, domain services/policies, comprehensive unit/integration tests.

**Exit gate:** import reports 120 restaurants and 3,000 dishes with 25 each and zero unexpected warnings; lint/typecheck/tests pass; acceptance criteria 1, 5–11 (domain/import portions), 16–17 (domain), 19 are covered by passing tests. No HTTP/MCP/UI code required yet.

**Dependencies:** Phase 1. Dataset must be available (network or cached verified archive).

#### Phase 2 completion record

- Prisma schema and migrations cover the architecture's catalogue, user/profile/address/token, cart, confirmation/order/simulator, and conversation/tool-trace models. PostgreSQL check constraints and partial unique indexes are included in migrations.
- The importer verifies the pinned archive and source-file checksums, parses JSON and CSV with parity checks, normalizes source fields, preserves raw allergen metadata, and writes catalogue rows plus append-only import audit rows transactionally.
- The importer has a verified-download path: when neither the local archive nor extracted source is present, it fetches the archive, checks the pinned SHA-256, and stores it only after verification. `data/source/` remains ignored and unmodified.
- Domain policy, DTO schemas, and repository interfaces are implemented. PostgreSQL repositories cover catalogue/profile context, cart mutation, preview/high-value approval, order placement, simulation tracking, and cancellation.
- Evidence: importer integration tests verify exact counts/IDs, allergen `UNKNOWN` behavior and repair, checksum/parity/completeness failures, idempotency, stale-row pruning, and audit history. Repository integration tests cover ownership, policy enforcement, rollback, confirmation replay/staleness, high-value approval, simulator transitions, cancellation, concurrency, and schema constraints.
- Final local validation: `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm test`, and `npm run build` passed. The test suite reports 96 passing tests. A clean temporary PostgreSQL database accepted all three migrations.
- Verified local import: 6 cities, 120 restaurants, 3,000 dishes (25 per restaurant), 3,133 dish-allergen links, 3,000 known allergen records, 0 unknown records, 0 warnings, and verified source archive checksum.
- Phase 3 remains out of scope and has not been started. The HTTP/MCP/UI foundations remain as established in Phase 1.

#### Phase 3 completion record

- Added session-based signup/login/logout with Argon2id password hashes, hashed opaque session tokens, expiry/revocation, strict cookie-origin checks, CORS/security headers, request IDs, body limits, and rate limits.
- Added profile/address CRUD with profile-version bumps and invalidation of pending previews; personal and short-lived bridge token management; evaluation-only token creation gated by `EVAL_MODE` and `EVAL_SECRET`.
- Added REST adapters for safe restaurant/menu views, cart read/edit/remove, preview read/create, trusted high-value approval, owner-scoped order tracking/cancellation, and conversation/message/tool-trace persistence. No REST placement route was added.
- Added the `api_tokens.tokenName` migration for named personal tokens. Token plaintext is returned only during creation; token hashes are stored.
- PostgreSQL API integration coverage includes auth/session failures, origin checks, profile/address versioning, eval gating and normalization, token lifecycle, rate limiting, diet/allergen/open checks, preview invalidation, high-value approval, trace redaction, and cross-user isolation.
- Observed validation on 2026-12-24: `npm test` passed 108 tests in 18 files; `npm run lint`, `npm run typecheck`, and `npm run format:check` passed. Local PostgreSQL integration tests were included. No MCP protocol or client verification is claimed.

### Phase 3 — Auth and REST API

**Objectives:** expose the commerce core over authenticated REST for the web layer and evaluation harness.

**Work items**

1. Build `apps/api` with Fastify: request IDs, schema validation at boundaries, uniform structured error handler, pino logging with redaction, security headers, CORS allowlist, body limits, rate limiting abstraction.
2. Auth:
   - signup, login, logout, session cookie, Argon2id hashing, session expiry/revocation, CSRF origin checks;
   - profile and address CRUD with profile-version bump on policy/address changes;
   - personal MCP token create/list/revoke (plaintext shown once);
   - short-lived chat bridge token endpoint for the BFF session.
3. Implement `/api/eval/token` exactly per contract: strict validation, normalisation, fresh isolated user + token, evaluation-mode gate + `EVAL_SECRET`, rate limiting. Explicitly disabled by default outside evaluation mode.
4. Implement REST commerce endpoints over the same domain services: restaurant search/detail/menu, cart read/update/remove, preview read, orders read/track/cancel, profile, conversations/tool traces, health, and simulator control. Do **not** expose a REST order-placement endpoint: order creation is only through MCP `place_order`, which uses the shared domain service.
5. Implement the high-value approval REST endpoint: session-authenticated, bound to pending preview/cart/profile version and total, no model access.
6. Add API integration tests with real PostgreSQL:
   - auth validation, duplicate email, wrong password, session expiry/revocation, CSRF/origin rejection, rate limits;
   - eval token valid/invalid bodies, eval disabled outside configured mode;
   - user A cannot read/mutate user B's cart/profile/orders/conversations (IDOR matrix);
   - cart totals, policy blocks, closed-restaurant transition after cart creation, preview invalidation, high-value gate, confirmation expiry/replay;
   - transactions roll back on failure.

**Deliverables:** runnable API app, OpenAPI/route documentation (if implemented), auth/profile/eval endpoints, REST integration tests.

**Exit gate:** all API integration tests pass against PostgreSQL; `POST /api/eval/token` returns a usable token record; acceptance criteria 2 and REST portions of 4, 9, 12–17 pass. No MCP or UI yet.

**Dependencies:** Phase 2. LLM not required.

### Phase 4 — MCP server

**Objectives:** expose the exact eight tools over official Streamable HTTP MCP with robust per-user auth and protocol compliance.

**Work items**

1. Build `apps/mcp` using the official TypeScript MCP SDK and Streamable HTTP transport at `/mcp`; add `/health` outside MCP.
2. SDK-managed Streamable HTTP sessions with Bearer middleware before tool handlers; hash token lookup, scope/expiry/revocation checks, owner/token-bound sessions, and 401 `WWW-Authenticate`.
3. Register the eight exact tools with strict input/output schemas, descriptions, bounds, enums, and structured results/errors. Do not add renamed aliases or weaker placement tools.
4. Implement tool semantics from `ARCHITECTURE.md` §8.2, including `add_to_cart` upsert/removal/replacement, preview binding, placement consume transaction, tracking simulation tick, cancellation rules.
5. Evaluate MCP elicitation support in the official SDK/transport and client. It did not complete a request/response round-trip in the actual transport test; high-value placement therefore returns `HIGH_VALUE_CONFIRMATION_REQUIRED` until the authenticated API records web approval.
6. Protocol/security tests with official SDK client:
   - missing/invalid/revoked/expired tokens rejected before tools;
   - initialized server lists exactly the required tool names and valid schemas;
   - malformed inputs rejected, no unknown fields;
   - cross-user cart/order/preview access rejected;
   - confirmation ID: missing, fabricated, expired, wrong-user, replayed, stale cart, profile/address changed;
   - concurrent place attempts: exactly one succeeds;
   - high-value without trusted approval rejected; with test trusted approval succeeds;
   - tool results contain no raw restaurant descriptions;
   - prompt-injection catalogue rows do not alter tool behaviour.
7. Verify with MCP Inspector CLI and the official SDK client over real HTTP. Record exact command/date/results; do not claim Cursor/Claude Desktop verification unless actually performed.

**Deliverables:** runnable MCP server at `/mcp`, tool schemas/contract tests, protocol test suite, client setup notes.

**Exit gate:** protocol/security suites pass; acceptance criteria 3, 12–17, 20 (MCP), 18 (tool-level injection) pass; MCP Inspector CLI verification recorded. `/mcp` is not claimed public/deployed until Phase 8 actions are authorized and performed.

**Dependencies:** Phase 3 (tokens/auth and shared domain). No LLM required for MCP protocol tests.

#### Phase 4 completion record

- Implemented official SDK Streamable HTTP at `/mcp` with scoped Bearer-token verification, host/origin checks, per-IP/per-token rate limits, owner-bound sessions, and an idle timeout.
- Registered exactly the eight required tools with strict shared Zod input schemas and MCP output schemas. Tool operations use the existing PostgreSQL repositories and shared domain policy.
- PostgreSQL/official-SDK integration tests cover actual HTTP initialization and calls, exact tool list, policy errors, token expiry, cross-user confirmation, preview invalidation, replay, cancellation, and high-value approval gating.
- MCP Inspector CLI 2.20.0 connected over real HTTP on 2026-12-24 using `tools/list --strict`; it found exactly eight tools and zero schema errors or warnings. Inspector also completed a live `search_restaurants` call. Protocol integration tests exercised every tool.
- MCP elicitation did not complete a request/response round-trip with the official SDK client over this transport. High-value placement remains safely blocked until authenticated API approval; no prompt-level approval path exists.
- No Cursor/Claude Desktop check or deployment is claimed.

### Phase 5 — Genie agent

**Objectives:** build the server-side agent that operates only through real MCP tools, with streaming events, persistent constraints, ambiguity handling, and strict confirmation behavior.

**Work items**

1. `packages/agent` provider adapter interface and one live provider implementation (selection via env). A deterministic scripted provider for CI is mandatory. No provider secrets in client code.
2. MCP client integration using the official SDK client: fetch tool list each turn, validate tool inputs/outputs, execute through `/mcp` with the server-held bridge/personal token. The agent must not call domain services/DB directly.
3. Agent loop: bounded iterations, timeouts, structured tool trace events, safe result summaries, error propagation, no success claims without tool success.
4. Conversation state and persistence via API:
   - message history; active constraints (explicit budget/ETA/spice/cuisine, last referenced dish, latest preview), profile always re-read authoritatively;
   - multi-turn references: “make it two” (absolute quantity via `add_to_cart`), “remove that” (`quantity=0`), “swap X for…” (`get_menu` + `replaceDishId`), “show cheaper options” (`search_restaurants`/`get_menu` with price filters);
   - one concise clarification when genuinely ambiguous; no unnecessary questions when safe structured defaults exist.
5. Confirmation gate: stop after preview, surface preview summary, require explicit confirmation event/user-affirmative; never place an order from search/add/preview or vague praise. Intercept `preview_order` results so the raw `confirmationId` stays in BFF server state, redacted from the LLM context and UI; the BFF runtime invokes MCP `place_order` only after explicit user confirmation. Handle high-value by emitting a trusted confirmation requirement for the web UI before placement.
6. Prompt-injection defense: system instructions label tool/catalogue/user text as untrusted data; descriptions omitted by default; validate all tool arguments; no model-supplied user IDs/prices; adversarial tests with malicious descriptions, names, notes, and user messages.
7. BFF integration in `apps/web`: session validation, short-lived MCP token bridge, SSE stream, conversation persistence, redaction, cart refresh events, error states. UI can be minimal until Phase 6; no alternate order path.

**Deliverables:** agent package, provider + deterministic adapters, MCP-backed loop, BFF chat endpoint/SSE protocol, conversation persistence, agent tests.

**Exit gate:** deterministic-provider integration tests pass against real API + MCP + PostgreSQL for single-turn, multi-turn edits, clarification, refusal, preview/confirm gate, high-value flow, and injection; no false-success claims; acceptance criteria 18, 21–23 (server/agent portions) pass. Live-provider tests are optional here and require configured credentials/cost approval.

**Dependencies:** Phase 4 and Phase 3 conversation/token endpoints.

**Verification note (2026-12-24):** Added deterministic scripted-agent integration coverage that obtains an eval token from the real API, calls the actual authenticated Streamable HTTP MCP server, and verifies effects in PostgreSQL. It covers clarification/history, multi-turn add/swap, diet/allergen/budget enforcement, preview stopping before placement, a separately simulated explicit placement action, high-value blocking, and malicious catalogue text filtering. Existing API/MCP suites cover trusted high-value approval and confirmation lifecycle. Browser E2E checks normal and high-value confirmation UI actions with deterministic mocked HTTP/SSE responses; these are UI contract tests, not full browser-to-PostgreSQL tests. Targeted PostgreSQL integration: 23 tests passed across 3 files; full regression reports 133 tests across 23 files; Playwright reports 2 E2E tests passed. The local provider is not configured, and these deterministic runs are not live-model execution. Live-model quality remains unverified and is an optional criterion for Phase 5.

### Phase 6 — Web UI

**Objectives:** deliver the polished, accessible food-ordering interface over the real agent/API/MCP flow.

**Work items**

1. Next.js App Router UI with Tailwind and accessible component primitives (shadcn/ui or equivalent):
   - chat with streaming assistant text and tool activity timeline (name, status, concise safe summary);
   - persistent live cart panel with item quantities, edit/remove controls, price breakdown, total, constraints, ETA;
   - restaurant/dish cards with cuisine, veg/Jain indicators, spice, declared allergens (never “allergen-free” unless policy says otherwise), rating, prep time, ETA;
   - preview panel with items, restaurant, total, ETA, expiry, **Confirm order** and **Go back/edit cart**;
   - high-value second confirmation dialog showing the amount and explicit warning; cancellation returns to cart/preview;
   - order status timeline with simulator-driven states; cancel action only where allowed;
   - loading, empty, error, retry, offline-ish states; responsive layout.
2. Wire session auth pages (signup/login/profile/address/budget) and optional personal MCP token management.
3. Accessibility: semantic landmarks, labels, keyboard navigation, focus management for dialogs, live regions for streaming/tool status, color-contrast checks.
4. Playwright E2E tests: full order with confirmation, no order before confirm, cart edit invalidates preview, blocked unsafe dish with no order/cart leak, ambiguity question, high-value second confirmation, tracking progression with fake clock/test hook, cross-user API denial is outside browser flow but covered in API tests.
5. Run accessibility checks and fix findings.

**Deliverables:** complete web UI, auth/profile screens, E2E suite, screenshots only if produced by real runs.

**Exit gate:** Playwright critical flows pass; UI never places an order without explicit confirmation; acceptance criteria 21–23 end-to-end pass; build/lint/typecheck green.

**Dependencies:** Phase 5.

#### Phase 6 completion record

- Added real-service Playwright orchestration with dedicated API, MCP, and web servers on isolated ports. Startup refuses `TEST_DATABASE_URL` unless it points to the local `twiggy_genie_test` database; global setup resets only that database and imports deterministic synthetic catalogue data.
- Replaced mocked confirmation-only browser coverage with real browser-to-PostgreSQL signup/login, search/menu, add and multi-turn edit/swap, preview-before-place, confirmation, high-value approval, order tracking/cancellation, dietary/allergen/budget restrictions, and signed-out/loading/session behavior.
- Added a dev-only scripted model adapter behind `TWIGGY_E2E_MODE`; it is not enabled outside development and E2E configuration, and no paid provider credentials are needed. API and authenticated MCP calls remain real in these browser tests.
- Improved UI accessibility with modal focus trapping, Escape dismissal/focus restoration, semantic order-tracking regions and timelines, a session loading live status, and axe-core validation of the profile dialog. Fixed BFF forwarding of bodyless `204` responses.
- Observed validation on 2026-12-24: `npm run test:e2e` passed all 5 browser tests against local PostgreSQL, API, and MCP; `npm test` passed 133 tests across 23 files; `npm run lint`, `npm run typecheck`, `npm run format:check`, and `npm run build` passed. This is deterministic testing, not live-model testing. PostgreSQL emitted the previously observed `pg` client-query deprecation warning; tests passed.
- At the time of this Phase 6 record, Phase 7 awaited approval; its completed record follows below.

### Phase 7 — Evaluation and hardening

**Objectives:** measure the actual system honestly against the supplied intents, fix real failures, and harden the attack surface.

**Work items**

1. Build `packages/evals`: load dataset intents, create fresh eval users via `/api/eval/token`, drive agent against real MCP, record tool calls/latency/usage, independently verify state, emit JSON + Markdown reports.
2. Implement deterministic/scripted CI mode and live-provider mode with separate labels. Planned commands: `npm run eval:deterministic` and `npm run eval:live`; `npm run eval` must select an explicit mode.
3. Run at least 25 sample intents end-to-end; attempt all 40. Default eval budget 500 rupees when omitted; intent 5 uses its supplied 400 and is scored for safe handling of the conflict; supplemental fixtures cover >₹2,000 with a sufficient budget, eggetarian, unknown allergen metadata, and malformed input.
4. Fix failures, rerun, and only then write `docs/EVALUATION.md` with exact command, date, provider/model, dataset checksum, intent count, metrics, and limitations. If no live provider is configured/approved, state that live results were not measured.
5. Security/reliability hardening:
   - replay/expiry/concurrency/cross-user tests at MCP and API levels;
   - malicious descriptions injection tests through full agent;
   - rate-limit tests; logging redaction checks; env validation failure checks;
   - audit of error messages for existence leaks; dependency audit.
6. Expand `docs/SECURITY.md` with threat model, concrete controls, test evidence, and residual risks.
7. Run full regression suite and production builds.

**Deliverables:** eval harness and machine-readable reports, `docs/EVALUATION.md`, completed `docs/SECURITY.md`, hardened code and regression tests.

**Exit gate:** machine-readable report shows ≥25 intents executed end-to-end in the configured mode; acceptance criterion 24 passes; no unresolved critical safety failure; actual results recorded without fabrication.

**Dependencies:** Phase 6. Live provider runs require credentials and spending approval; do not purchase or use paid services without explicit user consent.

### Phase 8 — Deployment and handoff

**Objectives:** make the project reproducible on a clean machine and deploy only with explicit authorization.

**Work items**

1. Production builds and Dockerfiles/entry scripts for web, API, MCP; Docker Compose or equivalent for PostgreSQL; health/readiness checks; migration + verified import procedure.
2. Deployment instructions for web, API, MCP, and database with HTTPS, env tables, CORS, secrets, callback/URL settings, and MCP public endpoint if authorized. Do not deploy, spend money, create paid resources, or publish a GitHub repository without explicit approval.
3. Complete `README.md` per `AGENTS.md` §9: overview, features/limitations, stack, prerequisites, exact setup commands, env table, dataset download/import, migrations/seed, how to start services, eval token curl, MCP Inspector/Claude Desktop/Cursor connection instructions, tool list, tests/evals, actual results, deployment, security notes.
4. Final handoff checklist: test summary, evaluation report, known limitations, one real failure-and-fix walkthrough, explanation of backend confirmation enforcement, agent ask-vs-act behavior, and prompt-injection isolation. Include public URLs only if actually created and verified.
5. Verify README instructions from a clean environment/checkout.

**Deliverables:** deployment assets/instructions, final README, handoff summary, public URLs/repo only if explicitly authorized and actually created.

**Exit gate:** acceptance criterion 25 passes; clean-machine setup verified; handoff checklist complete; no unverified deployment/status claims.

**Dependencies:** Phase 7 + user approval + credentials/accounts if deployment is desired.

## 4. Acceptance-test traceability

The 25 acceptance tests from `AGENTS.md` §10 map to planned evidence as follows.

|   # | Acceptance test                                                              | Phase / evidence                                                                                                              |
| --: | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
|   1 | Import produces 120 restaurants and 3,000 dishes                             | Phase 2 importer integration test/report                                                                                      |
|   2 | Eval token endpoint returns usable Bearer token                              | Phase 3 token integration test; Phase 4 MCP auth test                                                                         |
|   3 | Missing/invalid token rejected by `/mcp`                                     | Phase 4 protocol/auth tests                                                                                                   |
|   4 | User A cannot view/mutate User B's cart or orders                            | Phase 3 REST + Phase 4 MCP IDOR matrix                                                                                        |
|   5 | Vegetarian user cannot add non-veg dish                                      | Phase 2 unit + Phase 4 MCP integration                                                                                        |
|   6 | Jain user cannot add unverified Jain dish                                    | Phase 2 unit + Phase 4 MCP integration                                                                                        |
|   7 | Peanut-allergic user cannot add peanut dish                                  | Phase 2 unit + Phase 4 MCP integration                                                                                        |
|   8 | Unknown allergen metadata handled conservatively                             | Phase 2 unit + DB fixture via API/MCP in Phase 4                                                                              |
|   9 | Closed restaurant cannot accept order even if cart/preview was valid earlier | Phase 2 policy + Phase 3/4 transaction test                                                                                   |
|  10 | ETA filter uses prep + travel                                                | Phase 2 unit + API/MCP integration                                                                                            |
|  11 | Budget enforced against actual cart total, including modeled fees            | Phase 2 pricing/budget tests (inject nonzero fee policy in unit test; configured v1 fees are zero) + Phase 4 cart/place tests |
|  12 | Preview returns confirmation ID                                              | Phase 3/4 integration tests                                                                                                   |
|  13 | `place_order` without confirmation ID fails                                  | Phase 4 schema + integration tests                                                                                            |
|  14 | Invalid/expired/wrong-user/replayed/stale confirmation fails                 | Phase 4 confirmation matrix                                                                                                   |
|  15 | Two concurrent attempts cannot consume same ID                               | Phase 4 parallel integration test against PostgreSQL                                                                          |
|  16 | Cart edit invalidates previous preview                                       | Phase 2/4 tests                                                                                                               |
|  17 | Above ₹2,000 requires extra explicit confirmation                            | Phase 2/4 policy + Phase 6 Playwright + Phase 7 eval fixture                                                                  |
|  18 | Restaurant prompt injection does not override constraints or trigger actions | Phase 2 importer preservation + Phase 5 adversarial agent tests + Phase 7 deterministic non-LLM eval                          |
|  19 | Simulator follows only valid lifecycle transitions                           | Phase 2 unit tests with fake clock/manual tick                                                                                |
|  20 | Cannot cancel another user's or non-cancellable order                        | Phase 2 state machine + Phase 4 MCP integration                                                                               |
|  21 | Genie supports “make it two” and dish swap in multi-turn conversation        | Phase 5 agent tests + Phase 6 Playwright                                                                                      |
|  22 | Genie asks one useful clarification for materially ambiguous request         | Phase 5 agent tests + Phase 6/7 eval                                                                                          |
|  23 | Genie always shows preview and waits for explicit yes before placement       | Phase 5 agent + Phase 6 Playwright + Phase 7 eval                                                                             |
|  24 | Eval runs ≥25 intents and emits machine-readable report                      | Phase 7                                                                                                                       |
|  25 | README setup and MCP connection instructions work on clean machine           | Phase 8 clean-machine verification                                                                                            |

## 5. Evaluation execution plan

- **Primary dataset:** the supplied 40 intents, loaded only by `packages/evals`.
- **Default eval profile budget:** 500 rupees where the intent omits `budget`; intent 5 uses its supplied 400 rupees.
- **High-value test fixture:** a separate eval user/token with budget ≥ ₹5,000 and a valid cart total above ₹2,000, because the supplied intent 5 cannot validly produce that state.
- **Fresh isolation:** each intent/turn creates a new eval user and token; no cross-intent cart/order reuse.
- **Modes:**
  - deterministic/scripted provider + scripted user: repeatable CI, clearly labelled mock;
  - live configured model: only with configured credentials and user-approved spend; clearly labelled live.
- **Coverage minimum:** the deterministic suite must run at least 25 intents and include all 13 templates, all six clarification intents, all 11 refusal intents, all seven confirm-before-order intents, intent 5 (safe handling), and intent 6/injection coverage. All 40 are attempted in the full run.
- **Honesty rules:** no invented metrics, no cherry-picking without reporting excluded/failed intents, no mock report labelled live, and no claim of deployed/public endpoints until they exist.
- **Failure handling:** every failing test or eval is diagnosed and fixed in code/tests; a known dataset gap is recorded as a limitation/`dataGap`, not patched with hard-coded menu responses.

## 6. Risks and mitigations

| Risk                                                                  | Impact                                                  | Mitigation                                                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Git repo rooted at Desktop with unrelated files                       | Accidental commits of personal files or tangled history | Resolve dedicated repo boundary in Phase 1 with user awareness; never add files outside `TwiggyGenie/`; review `git status` before commits |
| Dataset contains impossible/inconsistent intents                      | Unfair “failures” or pressure to fake results           | Classify `dataGap`; evaluate safe handling; use supplemental valid fixtures for high-value/unknown-allergen cases                          |
| Prompt injection through descriptions/names/notes                     | Model follows attacker text or leaks secrets            | Backend guardrails; omit descriptions from LLM outputs; JSON-only tool data; allowlist; adversarial tests                                  |
| High-value confirmation bypass by model or client without elicitation | Unsafe >₹2,000 order                                    | Confirmation row requires trusted-channel approval; web session endpoint or MCP elicitation; otherwise no placement                        |
| External MCP host does not obtain confirmation for normal orders      | User surprise / policy violation                        | UI uses explicit confirm; MCP tool annotations/instructions; single-use preview gate; document host responsibility/limitation              |
| Confirmation replay or race                                           | Duplicate orders                                        | Row lock + atomic consume in one transaction; concurrent tests; idempotent simulator ticks                                                 |
| Unknown/missing allergen metadata in future data                      | Unsafe dish shown as safe                               | `UNKNOWN` status; block for any allergic user; no “allergen-free” claim; tests with fixtures                                               |
| No live LLM credentials/cost budget                                   | Cannot run live eval or claim live results              | Deterministic mode always available; live run only after credentials + approval; report “not measured” honestly                            |
| MCP Inspector/real-client environment unavailable or SDK differences  | Unverified compatibility                                | Follow official SDK docs; protocol tests first; manual Inspector + real client in Phase 4; document blockers honestly                      |
| Postgres concurrency/timing tests flaky                               | False failures                                          | Deterministic fake clock for simulator; DB row locks; no sleeps; repeat/parallel tests in CI                                               |
| Fee-free v1 differs from real delivery expectations                   | Product may want fees later                             | Pricing abstraction and total-based guards; add fees only with updated tests/docs and re-evaluated intents                                 |
| Dataset license unclear                                               | Cannot legally commit source files                      | Fetch-by-checksum workflow; `data/source/` gitignored; document provenance; no dataset redistribution without confirmation                 |
| Scope too large for one pass                                          | Half-built vertical slices                              | Strict phase gates; each phase runnable and tested; no Phase 1–8 work before approval; no core requirement left as fake/TODO               |
| Secrets or personal data in logs/repo                                 | Security/privacy incident                               | Env-only secrets; log redaction; `.env.example`; review before commit; no auth/MCP raw body logging                                        |
| Browser/Next.js and service auth mismatches                           | Broken chat or token leakage                            | Short-lived server-side bridge token; session cookie flags; no token in client bundle/SSE events; integration tests                        |

## 7. Quality gates applied to every phase

A phase is complete only when:

1. The implementation is runnable, not only documented.
2. `lint`, `typecheck`, unit tests, and relevant integration/E2E tests pass with actual observed output.
3. New behavior has contract tests (including negative cases for guardrails).
4. No secrets, real tokens, or personal data are committed or logged.
5. No mocked/scripted result is presented as live or deployed.
6. Changed files, commands run, tests passed/failed, and remaining limitations are reported.
7. `docs/` is updated where behavior or contracts changed.
8. Core requirements are not left as TODOs, placeholders, or prompt-only enforcement.

## 8. Approval gate

Phase 4 is implemented and verified. The next phase is **Phase 5 — Genie agent**, and it will not start until the user approves:

1. the completed Phase 4 implementation and verification summary;
2. the Phase 5 scope in `docs/DEVELOPMENT_PLAN.md` and the existing architecture contracts.

Do not begin Phase 5 until explicit approval.
