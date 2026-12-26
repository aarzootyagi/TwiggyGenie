# Twiggy Genie

Twiggy Genie is a food-ordering system made of three services on one shared TypeScript domain core:

| Workspace                            | Service                                                      | Current status                                                |
| ------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------- |
| `apps/web` (`@twiggy/web`)           | Next.js App Router web app                                   | Authenticated Genie UI and server-side MCP bridge implemented |
| `apps/api` (`@twiggy/api`)           | Fastify commerce API                                         | Phase 3 auth, profile, REST commerce, and eval-token routes   |
| `apps/mcp` (`@twiggy/mcp`)           | Node.js MCP server                                           | Phase 4 Streamable HTTP server with eight authenticated tools |
| `packages/config` (`@twiggy/config`) | Environment validation, structured logger, clock abstraction | Implemented with tests                                        |
| `packages/domain` (`@twiggy/domain`) | Shared commerce policies, schemas, and repository contracts  | Phase 2 complete; unit tested                                 |
| `packages/db` (`@twiggy/db`)         | Prisma schema, import pipeline, and PostgreSQL repositories  | Phase 2 complete; integration tested                          |

**Current phase:** Phase 8 clean-checkout reproducibility and handoff are verified; the public deployment gate remains unmet. No public deployment has been performed. The authenticated web BFF uses a configurable OpenAI-compatible LLM and the official MCP SDK; the model cannot access order placement, and preview confirmation IDs stay encrypted in owner-scoped server-side state. No live provider is configured. Phase 6 browser verification uses a scripted test-only model; Phase 7's separate 40-intent evaluation uses a deterministic lexical planner against real local API, authenticated MCP, and PostgreSQL services, not a live model. It passed 37/40 rubric checks with zero observed policy violations; three source-intent/catalogue mismatches remain. Provider usage and cost are not measured. See [`docs/EVALUATION.md`](docs/EVALUATION.md), [`docs/DEVELOPMENT_PLAN.md`](docs/DEVELOPMENT_PLAN.md), and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Stack

- Node.js 22 and npm workspaces (see `.nvmrc`)
- TypeScript 5.9 with strict settings
- Next.js 16 (App Router), React 19, Tailwind CSS 4
- Fastify 5 for the API and MCP HTTP services
- PostgreSQL 17 via Docker Compose
- Prisma 7 with the PostgreSQL driver adapter
- Zod 4 environment validation, Pino structured logging with redaction
- ESLint, Prettier, Vitest, and GitHub Actions CI

## Prerequisites

- Node.js 22 and npm 10+
- Docker Engine/Desktop with `docker compose`
- `openssl` (or another cryptographically secure random source) to generate local secrets

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

   `postinstall` generates the Prisma client. The generated client is ignored by Git.

2. Create local environment configuration:

   ```bash
   cp .env.example .env
   ```

   Replace `AUTH_SECRET` and `EVAL_SECRET` with independent random values, for example:

   ```bash
   openssl rand -hex 32
   ```

   Never commit `.env`. Only `.env.example` belongs in the repository. Some hosts already use port `5432`; if so, set `POSTGRES_PORT` (for example `5433`) in `.env` and update both database URLs to the same port.

3. Start PostgreSQL:

   ```bash
   docker compose up -d db
   ```

   The Compose initialization creates the development database (`twiggy_genie`) and the separate test database (`twiggy_genie_test`). The database volume persists across restarts. Use `docker compose down -v` only when a clean local database volume is intended.

4. Apply migrations:

   ```bash
   npm run db:migrate
   ```

5. Import the verified catalogue and seed the city rows:

   ```bash
   npm run db:import
   ```

   This downloads the pinned archive if it is absent, verifies its checksum, validates source files, and transactionally imports the 120 restaurants and 3,000 dishes. The archive is not committed because its license is not established.

6. Start the services:

   ```bash
   npm run dev
   ```

   `predev` builds the shared packages first.

| Service     | Local URL                   | Phase 1 check               |
| ----------- | --------------------------- | --------------------------- |
| Web         | `http://localhost:3000`     | `GET /api/health`           |
| API         | `http://localhost:4000`     | `GET /health`, `GET /ready` |
| MCP service | `http://localhost:4001`     | `GET /health`, `GET /ready` |
| PostgreSQL  | `localhost:5432` by default | `docker compose ps`         |

## Configuration

Copy `.env.example` to `.env` and adjust as needed. Secrets are never committed.

| Variable                | Purpose                                                                           | Default / notes                          |
| ----------------------- | --------------------------------------------------------------------------------- | ---------------------------------------- |
| `NODE_ENV`              | Runtime mode                                                                      | `development`                            |
| `LOG_LEVEL`             | Pino log level                                                                    | `info`                                   |
| `PORT`                  | Next.js web listen port                                                           | `3000`                                   |
| `API_HOST`, `API_PORT`  | API listen address                                                                | `0.0.0.0`, `4000`                        |
| `MCP_HOST`, `MCP_PORT`  | MCP listen address                                                                | `0.0.0.0`, `4001`                        |
| `MCP_ALLOWED_HOSTS`     | Comma-separated Host header allowlist                                             | Loopback hosts for local development     |
| `MCP_ALLOWED_ORIGINS`   | Comma-separated allowed Origin values                                             | `http://localhost:3000`                  |
| `DATABASE_URL`          | Prisma/PostgreSQL application connection                                          | Compose local URL                        |
| `TEST_DATABASE_URL`     | Test database connection                                                          | Separate test database                   |
| `AUTH_SECRET`           | Required API configuration secret; opaque session/token values are hashed at rest | At least 32 characters; generate locally |
| `EVAL_MODE`             | Enables evaluation-only routes when true                                          | `false`                                  |
| `EVAL_SECRET`           | Required when `EVAL_MODE=true`                                                    | At least 32 characters; evaluation only  |
| `WEB_ORIGIN`            | Allowed browser origin for API CORS and future origin checks                      | `http://localhost:3000`                  |
| `API_URL`               | Server-side API base URL for the web app                                          | `http://localhost:4000`                  |
| `MCP_URL`               | MCP endpoint URL                                                                  | `http://localhost:4001/mcp`              |
| `NEXT_PUBLIC_APP_NAME`  | Web app display name                                                              | `Twiggy Genie`                           |
| `TWIGGY_OPENCODE_LOCAL` | Opt-in local OpenCode adapter for development only                                | `false`; requires the local OpenCode app |
| `LLM_PROVIDER`          | Server-only chat-completions adapter                                              | `openai-compatible`                      |
| `LLM_MODEL`             | Provider model ID                                                                 | Set to a model enabled for your account  |
| `LLM_API_KEY`           | Server-only provider credential                                                   | Supply locally; never commit             |
| `LLM_BASE_URL`          | OpenAI-compatible API base URL                                                    | `https://api.openai.com/v1`              |

The API and MCP services validate their environment at startup and fail fast with variable paths (never values). The web health route validates its required configuration when requested. Chat requests require all four `LLM_*` values when `TWIGGY_OPENCODE_LOCAL=false`; the provider key is read only by the server-side BFF. The optional OpenCode adapter is described in [`docs/LOCAL_OPENCODE.md`](docs/LOCAL_OPENCODE.md). It is disabled by default and rejected outside `NODE_ENV=development`. `.env.example` contains placeholders only. The same `AUTH_SECRET` must be supplied to API and web processes because it protects server-side conversation state; do not generate different values per process.

Compose-only local database settings are `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_TEST_DB`, and `POSTGRES_PORT`. `COMPOSE_PROJECT_NAME` and `POSTGRES_VOLUME_NAME` can be overridden to isolate a Compose project/volume; the defaults preserve the normal local project. Keep the local database password out of production. `MCP_SERVER_NAME` and `MCP_SERVER_VERSION` are optional MCP metadata settings (defaults: `twiggy-genie` and `0.1.0`).

## Database and tests

```bash
# Apply migrations to the development database
npm run db:migrate

# Apply migrations to the separate test database
npm run db:migrate:test

# Lint, typecheck, format check, tests, and build
npm run lint
npm run typecheck
npm run format:check
npm test
npm run test:e2e
npm run build
```

For a clean checkout walkthrough and exact verified commands, see [`docs/SETUP.md`](docs/SETUP.md).

`npm test` runs domain, API, MCP, agent, and PostgreSQL integration tests, including the deterministic scripted-agent flow against real API + authenticated MCP + PostgreSQL. It requires PostgreSQL and migrated test tables: start the database and run `npm run db:migrate:test` first. Integration suites reset the dedicated test database tables; do not point `TEST_DATABASE_URL` at a database containing user data. `npm run test:e2e` first builds shared packages, then starts isolated API, MCP, and Next.js development servers on ports 4102, 4103, and 3100. Playwright verifies browser-to-PostgreSQL signup/login, search/menu/cart edits, preview/confirmation, high-value approval, tracking/cancellation, policy restrictions, session loading, and profile-dialog accessibility. The E2E global setup resets and seeds only `TEST_DATABASE_URL`; the config refuses any database other than the local `twiggy_genie_test`. This suite uses a deterministic scripted model and real API/MCP/PostgreSQL services, not mocked API/SSE and not a live model. It also requires the test database migration (`npm run db:migrate:test`) and Playwright Chromium:

```bash
npx playwright install chromium
```

Import or refresh the catalogue:

```bash
npm run db:import
```

The importer uses the verified local archive/extracted data under ignored `data/source/`. If absent, it downloads the pinned archive, checks its SHA-256 before storing it, then validates file checksums and JSON/CSV parity. It does not modify the source files. The import is transactional and repeatable; each successful run appends an audit record.

Create a new Prisma migration after schema changes:

```bash
npm run db:migrate:dev -- --name <migration_name>
```

## Dataset

The supplied dataset is kept under `data/source/` and intentionally ignored by Git because the archive has no license file. Phase 2 verified/imported 120 restaurants and 3,000 dishes (25 per restaurant) with 3,133 declared allergen links. The pinned archive SHA-256 is checked before import. See [`docs/DATA_DICTIONARY.md`](docs/DATA_DICTIONARY.md) for provenance, checksums, mappings, and conservative allergen handling, and [`docs/DATA_SOURCES_RESEARCH.md`](docs/DATA_SOURCES_RESEARCH.md) for the source/license review. No unlicensed expansion data was imported.

## External contract status

- The API implements signup/login/logout, session-backed profiles and addresses, personal/bridge tokens, restaurant search/menu, cart edits, preview/high-value approval, order tracking/cancellation, and conversation/tool-trace persistence. REST intentionally has no order-placement endpoint; placement remains MCP-only.
- `POST /api/eval/token` creates a fresh isolated user and hashed, expiring MCP token. It is disabled unless `EVAL_MODE=true` and `EVAL_SECRET` is configured; send the secret in `X-Eval-Secret`. Example:

  ```bash
  curl -X POST http://localhost:4000/api/eval/token \
    -H 'Content-Type: application/json' \
    -H "X-Eval-Secret: $EVAL_SECRET" \
    -d '{"diet":"veg","allergens":["peanuts"],"city":"Delhi","budget":500}'
  ```

- `/mcp` uses the official TypeScript MCP SDK Streamable HTTP transport and exposes exactly `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. Requests require an active scoped Bearer token. Tools use the shared domain/database services for policy and ownership enforcement.
- `place_order` requires the one-time preview confirmation. Above ₹2,000, trusted approval must already be recorded through the authenticated API; an MCP tool cannot self-approve. Elicitation is not claimed as supported.
- Start the API and MCP services, obtain a protected evaluation token, then inspect the live endpoint with the official Inspector CLI:

  ```bash
  npx --yes @modelcontextprotocol/inspector --cli \
    --server-url http://localhost:4001/mcp --transport http \
    --header "Authorization: Bearer $MCP_TOKEN" \
    --method tools/list --format json --strict
  ```

  Phase 4 verification on 2026-12-24: Inspector CLI 2.20.0 connected over HTTP, listed exactly the eight required tools, and reported zero schema errors or warnings. Inspector `tools/call` also successfully called `search_restaurants`; the PostgreSQL-backed official-SDK integration tests exercised all eight tools.

- The server-only live adapter supports an OpenAI-compatible Chat Completions endpoint configured through `LLM_PROVIDER`, `LLM_MODEL`, and `LLM_API_KEY`; no credentials are bundled. Local browser tests use deterministic callbacks and do not exercise or represent a live model. The Phase 7 deterministic dataset harness is documented in [`docs/EVALUATION.md`](docs/EVALUATION.md) and does not measure LLM performance.

Phase 5 validation observed on 2026-12-24: 133 tests passed across 23 files, including API + MCP + PostgreSQL deterministic agent integration; 2 mocked Playwright UI confirmation tests passed; lint, typecheck, format check, and production build passed.

Phase 6 validation observed on 2026-12-24: 5 Playwright browser E2E tests passed against the dedicated local PostgreSQL test database, real API, and authenticated MCP service. Coverage includes signup/login/session handling, search and menu, multi-turn quantity edit and dish replacement, pre-placement preview, confirmed order placement, high-value approval, tracking/cancellation, diet/allergen/budget blocking, and keyboard/focus/dialog accessibility checked with axe-core. The test provider is scripted and test-only; no live-model execution or deployment is claimed. The E2E setup resets only the explicitly guarded local `twiggy_genie_test` database. See [`docs/DEVELOPMENT_PLAN.md`](docs/DEVELOPMENT_PLAN.md) for the phase record.

## Deployment readiness and limitations

Local clean-checkout build and service verification are not production deployment. No public service, cloud resource, provider account, or paid service has been created. The repository currently has no container images or deployment manifests. [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) documents the required architecture, runtime configuration, migration/import process, backups, health checks, and go-live gates. Production use still needs infrastructure, a security/operations review, multi-instance state/rate-limit design, monitored backups, assessment of current dependency advisories, and configured model credentials if LLM chat is desired.

## Security

See [`docs/SECURITY.md`](docs/SECURITY.md) for the threat model and residual risks. The application is not certified or currently deployed for production.

## Handoff

See [`docs/HANDOFF.md`](docs/HANDOFF.md) for the final local validation, commands, evaluation, limitations, and deployment status. The public source repository is [github.com/aarzootyagi/TwiggyGenie](https://github.com/aarzootyagi/TwiggyGenie); there are no live web or MCP URLs.

## Repository

This directory is its own Git repository. Unrelated files outside `TwiggyGenie/` are not part of this project and must not be added.
