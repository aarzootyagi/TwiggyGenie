# Clean-checkout setup

This guide builds Twiggy Genie locally. It does not deploy services or require a model-provider credential.

## Requirements

- macOS or Linux with a POSIX-compatible shell
- Git
- Node.js 22.x (`.nvmrc`) and npm 10+ (`nvm use` if nvm is installed; otherwise select Node 22 by your Node manager)
- Docker with Docker Compose v2
- OpenSSL (or an equivalent secure random generator)
- `unzip` (used to read/extract the downloaded, checksum-verified dataset archive)
- Internet access for npm packages and, if not cached, the pinned dataset archive

## Fresh checkout

```bash
git clone https://github.com/aarzootyagi/TwiggyGenie.git
cd TwiggyGenie
nvm use
npm ci
cp .env.example .env
```

Edit `.env` and replace both `AUTH_SECRET` and `EVAL_SECRET` with independent `openssl rand -hex 32` values. Keep the generated values private. `.env.example` contains local-only database credentials and placeholder provider values; do not use those credentials outside local development. Keep `EVAL_MODE=false` for normal local use.

The default local database maps host port 5432. If that port is occupied, change `POSTGRES_PORT` in `.env` and keep both `DATABASE_URL` and `TEST_DATABASE_URL` host ports aligned. Compose creates a separate `twiggy_genie` and `twiggy_genie_test` database on first initialization.

## Database and catalogue

```bash
docker compose up -d db
docker compose ps
npm run db:migrate
npm run db:migrate:test
npm run db:import
```

`npm run db:import` seeds the six supported cities and imports the checksum-verified source catalogue. It downloads the pinned archive if `data/source/` is absent. The importer is transactional and can be rerun. Dataset files are ignored by Git because the source archive has no license file; confirm rights before redistributing or using the catalogue outside this local evaluation project.

Do not use `npm run db:reset` on a database with data: it runs `docker compose down -v`. The regular test, e2e, and evaluation commands reset the dedicated test database. Never point `TEST_DATABASE_URL` at the development database or a database containing user data.

## Run the three services

```bash
npm run dev
```

This starts API on `http://localhost:4000`, MCP on `http://localhost:4001`, and web on `http://localhost:3000`. The web `/api/health` is a web-process/configuration liveness check. API `/ready` and MCP `/ready` also perform a database query.

The UI and backend can start without an LLM provider, but chat turns require the four `LLM_*` settings. There is no scripted provider fallback in normal development mode.

Stop the process with Ctrl-C. Local PostgreSQL remains in its Compose volume until intentionally stopped. `docker compose down` stops the container but preserves the volume.

## Verify

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
npm run build
```

Vitest integration tests and Playwright setup require the migrated test database; both are guarded to the local `twiggy_genie_test` database. The scripted browser provider is test-only, not a live LLM.

Optional real-service deterministic dataset evaluation:

```bash
npm run eval
```

This command requires the same dedicated test database and resets only it. It uses the real local API/MCP/PostgreSQL services and a deterministic planner, not a model. See [`EVALUATION.md`](EVALUATION.md).

## Service checks and external MCP

```bash
curl -fsS http://localhost:3000/api/health
curl -fsS http://localhost:4000/health
curl -fsS http://localhost:4000/ready
curl -fsS http://localhost:4001/health
curl -fsS http://localhost:4001/ready
```

For MCP Inspector, first issue a short-lived token only in an explicitly configured evaluation environment (`EVAL_MODE=true`, a private `EVAL_SECRET`), then use the README Inspector command with the token in `Authorization: Bearer …`. Do not put token values in shell history, screenshots, source control, or shared logs. Disable evaluation mode after the evaluation.

## Production build and local process start

On a deployment host with environment variables injected by its secret manager:

```bash
npm ci
npm run build
npm run start -w @twiggy/api
npm run start -w @twiggy/mcp
PORT=3000 npm run start -w @twiggy/web
```

Run the three start commands as separate managed processes/containers. Set the required service-specific environment from [`DEPLOYMENT.md`](DEPLOYMENT.md). For actual network exposure, TLS, PostgreSQL operations, backups, and multi-instance considerations, use that deployment guide; these commands alone do not constitute a production deployment.
