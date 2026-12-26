# Railway deployment preparation

**Status: instructions only.** No Railway project, service, database, environment variable, domain, or deployment has been created or changed. Do not deploy publicly until the blockers below are cleared and the owner approves.

## Important release blockers

- `npm audit` reports **4 high-severity findings** in `prisma`, `@prisma/config`, `effect`, and `mysql2`. npm currently offers Prisma 8.0.1 as a **major** upgrade. Do not run `npm audit fix --force`; upgrade and regression-test Prisma/migrations, or obtain a documented risk acceptance before public production.
- The catalogue source archive has no license file. Obtain legal approval for production use and display before importing it into a public service.
- Production database roles, backups/PITR, a restore drill, DNS/origin allowlists, and public ingress have not been created or verified.
- MCP session storage and API/MCP rate limits are process-local. Keep each API/MCP service at one replica; do not enable multi-region, serverless sleep, or horizontal scaling until shared session/rate-limit state or a tested routing design exists.
- `npm install`/`npm ci` reports Next ESLint peer-range warnings. Tests/lint pass, but resolve or formally accept this before release. Some PostgreSQL integration runs also report the known `pg` overlapping-query deprecation warning.

## Railway service layout

Railway supports shared npm-workspace monorepos with separate service start commands. This repository has one root `package-lock.json`, workspace imports, no app Dockerfiles, and root build scripts, so use the repository root for **all three** application services. Do not set a service root to `/apps/api`, `/apps/mcp`, or `/apps/web`; doing so can omit the shared packages and root lockfile. Use Railway's Railpack builder; do not add a root `railway.json` that would apply one start command to all services. Railway currently marks Config-as-Code deprecated, so these instructions use per-service dashboard settings.

Create an Empty Railway project and add:

1. A Railway PostgreSQL service named `Postgres`. Keep it private; verify the selected plan's automated backups/PITR and retention, and schedule a restore test.
2. Three services from the same GitHub repository and `main`: `API`, `MCP`, and `Web`. Leave Root Directory at the repository root.
3. Build commands (Railway installs from the root npm lockfile first):

   | Service | Build command                                            |
   | ------- | -------------------------------------------------------- |
   | API     | `npm run build:packages && npm run build -w @twiggy/api` |
   | MCP     | `npm run build:packages && npm run build -w @twiggy/mcp` |
   | Web     | `npm run build:packages && npm run build -w @twiggy/web` |

4. Start commands:

   | Service | Start command                                                                              | Port variables                                   |
   | ------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
   | API     | `unset MIGRATION_DATABASE_URL; API_PORT="${PORT:-4000}" exec npm run start -w @twiggy/api` | `PORT=4000`, `API_PORT=4000`, `API_HOST=0.0.0.0` |
   | MCP     | `MCP_PORT="${PORT:-4001}" npm run start -w @twiggy/mcp`                                    | `PORT=4001`, `MCP_PORT=4001`, `MCP_HOST=0.0.0.0` |
   | Web     | `npm run start -w @twiggy/web`                                                             | `PORT=3000`                                      |

   Keep each `PORT` and app-specific port equal so Railway's target port and the process listener agree. The API and MCP default host is `0.0.0.0`; set it explicitly. Verify the deployed logs show Node 22, required by the root `engines` field.

5. Generate public HTTPS domains for **Web** and **MCP** only. Keep API and PostgreSQL private. Web-to-API/MCP traffic should use Railway private networking. The public MCP URL is `https://<MCP-domain>/mcp` and still requires per-user Bearer tokens.
6. Deploy in order: database, API/migrations, MCP, then Web. Do not attach the migration command to all three services or allow first-deploy races. Use one API replica and one MCP replica.

## Environment variables

Use Railway Variables/Shared Variables, not repository files. Reference syntax is Railway's `${{Service.VARIABLE}}` and `${{shared.VARIABLE}}`.

| Service                      | Variables to set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Postgres**                 | Create secret service variables `APP_DATABASE_URL` for a non-owner runtime role and `MIGRATION_DATABASE_URL` for a separate DDL-capable role. These are full connection URLs and must stay private. Do not point application services at the provider's default administrator URL.                                                                                                                                                                                                                                                                                                                                                        |
| **Shared**                   | `AUTH_SECRET` = one fresh random value (at least 32 characters), shared only with API and Web. Generate locally with `openssl rand -hex 32`; paste directly into Railway's protected variable UI and do not put it in shell history, source control, or this document.                                                                                                                                                                                                                                                                                                                                                                    |
| **API**                      | `NODE_ENV=production`; `LOG_LEVEL=info`; `API_HOST=0.0.0.0`; `PORT=4000`; `API_PORT=4000`; `DATABASE_URL=${{Postgres.APP_DATABASE_URL}}`; `AUTH_SECRET=${{shared.AUTH_SECRET}}`; `WEB_ORIGIN=https://${{Web.RAILWAY_PUBLIC_DOMAIN}}`; `MCP_URL=http://${{MCP.RAILWAY_PRIVATE_DOMAIN}}:4001/mcp`; `EVAL_MODE=false`. Do not set `EVAL_SECRET`. Add `MIGRATION_DATABASE_URL=${{Postgres.MIGRATION_DATABASE_URL}}` only for the API pre-deploy migration command, and use the start command above to remove it from the running API process. `MCP_URL` is currently unused by the API but keep the validated service configuration explicit. |
| **MCP**                      | `NODE_ENV=production`; `LOG_LEVEL=info`; `MCP_HOST=0.0.0.0`; `PORT=4001`; `MCP_PORT=4001`; `DATABASE_URL=${{Postgres.APP_DATABASE_URL}}`; `WEB_ORIGIN=https://${{Web.RAILWAY_PUBLIC_DOMAIN}}`; `MCP_ALLOWED_HOSTS=<MCP public hostname>,<MCP private hostname>,healthcheck.railway.app`; `MCP_ALLOWED_ORIGINS=https://${{Web.RAILWAY_PUBLIC_DOMAIN}}`. Add only exact origins for any separately approved browser MCP client; do not use `*`. Host entries are hostnames only, without scheme or port.                                                                                                                                    |
| **Web**                      | `NODE_ENV=production`; `LOG_LEVEL=info`; `PORT=3000`; `API_URL=http://${{API.RAILWAY_PRIVATE_DOMAIN}}:4000`; `MCP_URL=http://${{MCP.RAILWAY_PRIVATE_DOMAIN}}:4001/mcp`; `WEB_ORIGIN=https://${{Web.RAILWAY_PUBLIC_DOMAIN}}`; `AUTH_SECRET=${{shared.AUTH_SECRET}}`; `TWIGGY_OPENCODE_LOCAL=false`; `NEXT_PUBLIC_APP_NAME=Twiggy Genie`. Do not provide a database URL to Web.                                                                                                                                                                                                                                                             |
| **Web (optional live chat)** | Only if chat is intentionally enabled in public production: `LLM_PROVIDER=openai-compatible`, an approved `LLM_MODEL`, server-only `LLM_API_KEY`, and an HTTPS `LLM_BASE_URL`. Keep the key only in Railway's Web service secret variables. If these are omitted, do not advertise live chat as available.                                                                                                                                                                                                                                                                                                                                |

`TWIGGY_OPENCODE_LOCAL` is **development-only**. Never enable it in Railway/public production, never put OpenCode OAuth/service credentials in Railway, and never copy credentials from OpenCode. Local OpenCode authentication stays managed by OpenCode on the developer's machine; it is not a production credential source.

## Migrations, catalogue, and health checks

- Provision separate PostgreSQL roles: a DDL-capable migration role and an application runtime role limited to `CONNECT`, schema `USAGE`, required table CRUD, and sequence operations (including default privileges for future migration-created objects). Store their connection URLs as the Postgres service's secret `MIGRATION_DATABASE_URL` and `APP_DATABASE_URL`. Do not use the provider's administrator credential as the permanent API/MCP runtime URL.
- Run `npm run db:migrate` exactly once per release, serially, before dependent services start. A safe Railway pipeline can run it as the API service's **Pre-deploy Command** using a migration-only `MIGRATION_DATABASE_URL`, with command `DATABASE_URL="$MIGRATION_DATABASE_URL" npm run db:migrate`; the API start command must unset `MIGRATION_DATABASE_URL` before launching the app, and the migration variable must never be exposed to the running API process. Keep this pre-deploy step on API only. Review migration locks/timeouts and use backward-compatible migrations for staged service deployments.
- After legal approval and successful migration, initialize/refresh catalogue data as a separate controlled operation using the same built release: authenticate/link the Railway CLI to the correct project/environment, then run `railway ssh --service API -- node /app/packages/db/dist/import/cli.js`. This downloads the pinned source archive and checksum-verifies it without resetting PostgreSQL. Review the structured import counts/audit before exposing ordering. The local equivalent is `npm run db:import`; do not run that build wrapper inside a production runtime container. Do not commit the archive or bundle it into a public image. Never point the import at a developer database.
- Configure health checks in each Railway service's Deploy settings: Web `/api/health` (configuration/process liveness only); API `/ready` and MCP `/ready` (database readiness). Railway health checks need to reach the service's configured `PORT`. MCP host allowlisting includes Railway's `healthcheck.railway.app`.
- Keep Web/API/MCP deployment logs and access restricted. Check that Authorization, cookies, passwords, `AUTH_SECRET`, database URLs, model keys, and confirmation IDs are redacted.

## Manual dashboard checklist

1. In Railway, create an **Empty Project** and a production environment; confirm workspace billing/usage limits before provisioning anything.
2. Add PostgreSQL and set private networking/backups. Create the migration/runtime roles; do not create a public TCP proxy.
3. Add API, MCP, and Web as three separate services from `origin/main`. For each, select Railpack, keep the repo-root workspace context, set the build/start commands above, and set only the variables for that service.
4. Add the Web/MCP public domains, then fill in the exact host/origin values and private service-reference URLs. Do not expose API or PostgreSQL publicly.
5. Review every staged variable/service change before applying it. On API only, set **Settings → Deploy → Pre-deploy Command** to `DATABASE_URL="$MIGRATION_DATABASE_URL" npm run db:migrate`; verify the start command unsets `MIGRATION_DATABASE_URL` before the API process starts. This command runs once before each API deployment, and must not be configured on MCP or Web. Deploy API first, then MCP, then Web. After legal approval, run the catalogue import command above once and inspect its result before exposing ordering.
6. Check `/health` and `/ready` for API/MCP and `/api/health` for Web; verify logs, private service calls, auth, and MCP Bearer rejection without placing an order. Test backups and restore before accepting real users/orders.
7. Keep replicas at one for API and MCP and disable evaluation mode. Do not treat a successful health check/build as deployment or order-flow verification.

Railway references: [shared monorepos](https://docs.railway.com/guides/monorepo), [variables](https://docs.railway.com/guides/variables), [private networking](https://docs.railway.com/networking/private-networking), [health checks](https://docs.railway.com/guides/healthchecks), and [pre-deploy commands](https://docs.railway.com/deployments/pre-deploy-command).
