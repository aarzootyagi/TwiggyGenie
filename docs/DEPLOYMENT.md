# Deployment architecture and checklist

**Status:** deployment preparation only. No cloud account, paid resource, public service, or live endpoint has been created or verified. Do not interpret a successful local build as production readiness.

For the Railway-specific monorepo dashboard setup, exact per-service commands/variables, and Railway blockers, see [`RAILWAY.md`](RAILWAY.md). These remain preparation instructions; no Railway settings have been applied.

## Target architecture

```text
Browser ── HTTPS ──> Web (Next.js BFF/UI)
                         ├── private HTTPS ──> API (Fastify)
                         └── private HTTPS ──> MCP (Fastify/Streamable HTTP)
External MCP client ── HTTPS ──> MCP
API + MCP ── private TLS/network ──> PostgreSQL
```

Required infrastructure:

- One web runtime, one API runtime, and one MCP runtime. They can be separate services/containers from the same repository build; no Dockerfiles or deployment manifests are currently included.
- A PostgreSQL service with persistent encrypted storage, TLS, automated backups/PITR, restore testing, monitoring, and a private network. Do not expose the DB publicly.
- A TLS-terminating ingress/reverse proxy with correct host forwarding, request-size/time limits, and an HTTPS-only public MCP route. Web is public; API may be private behind the web BFF if the chosen client flow permits; MCP must be reachable by authorized external MCP clients when that capability is required.
- DNS, certificates, platform logs/metrics/alerts, secret management, and a deployment pipeline with least-privilege access.
- A single instance per API/MCP process until rate-limit storage and MCP session management are made shared or a verified sticky-routing design is in place.

No provider account is necessary to run the API, MCP, or web app without chat. If live LLM chat is enabled, the provider key and usage/cost controls must be supplied and approved by the operator; this repository has not verified a live model.

## Build and process commands

From a clean checkout using Node 22/npm 10:

```bash
npm ci
npm run build
```

Run in separate managed service processes:

```bash
npm run start -w @twiggy/api
npm run start -w @twiggy/mcp
PORT=3000 npm run start -w @twiggy/web
```

The platform must provide environment variables to each process; do not bake `.env`, secrets, or catalogue credentials into images. There are no maintained production Dockerfiles, Helm charts, Terraform, or cloud-specific templates today. An operator must supply an appropriately hardened runtime/image and deployment configuration.

## Runtime configuration by service

Use a secret manager or protected platform environment, not committed `.env` files.

| Service               | Required configuration                                                                                                    | Recommended production values                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API                   | `NODE_ENV`, `LOG_LEVEL`, `API_HOST`, `API_PORT`, `DATABASE_URL`, `AUTH_SECRET`, `WEB_ORIGIN`, `MCP_URL`, `EVAL_MODE`      | `NODE_ENV=production`; `EVAL_MODE=false`; `AUTH_SECRET` is a random secret of at least 32 characters and is identical in API and web; exact HTTPS browser origin; internal service URL for MCP; use a least-privilege runtime DB role          |
| MCP                   | `NODE_ENV`, `LOG_LEVEL`, `MCP_HOST`, `MCP_PORT`, `DATABASE_URL`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS`, `WEB_ORIGIN` | `NODE_ENV=production`; exact public/proxy Host values (hostnames without scheme/port per current validation); exact allowed browser origins; private DB URL; no wildcard host/origin                                                           |
| Web                   | `NODE_ENV`, `LOG_LEVEL`, `PORT`, `API_URL`, `MCP_URL`, `WEB_ORIGIN`, `NEXT_PUBLIC_APP_NAME`, `AUTH_SECRET`                | `NODE_ENV=production`; internal API/MCP URLs over trusted network; exact HTTPS origin; same `AUTH_SECRET` as API; no DB URL in web process                                                                                                     |
| Web (optional chat)   | `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_BASE_URL`                                                                | Only configure an approved provider/model and server-side key if live chat is wanted. No live-provider behavior is verified.                                                                                                                   |
| API (evaluation only) | `EVAL_SECRET` when `EVAL_MODE=true`                                                                                       | Omit `EVAL_SECRET` and keep `EVAL_MODE=false` in ordinary production. If a controlled evaluation is explicitly approved, use an isolated environment, private secret, rate/usage monitoring, short exposure window, and turn it off afterward. |

For the current Railway deployment, `WEB_ORIGIN` defaults in production to `https://twiggyweb-production-87cf5b0c.up.railway.app` when it is unset. Set that exact origin on both Web and API (and on MCP where required); an explicit value overrides the default. Do not include a route path. The Web BFF receives the browser's `Origin`, compares it with this exact configured origin, then forwards that configured origin to the private API. `API_URL` must point to the private API service URL, not the public Web URL. A custom Web domain requires updating `WEB_ORIGIN` consistently on the relevant services.

`AUTH_SECRET` is shared by API and web because server-side encrypted conversation state must remain readable across web instances. Rotate it only with a planned invalidation/rotation procedure; do not casually change one service independently. Session and personal-token hashes are stored in PostgreSQL, while MCP Streamable HTTP session objects and rate limits are currently process-local.

`MCP_ALLOWED_HOSTS` is checked against the request Host, and `MCP_ALLOWED_ORIGINS` is checked against any request Origin. Configure the externally presented host/origin at the proxy boundary. Do not enable trusted proxy IP parsing unless the platform proxy chain is known and configured; otherwise per-IP controls may see the proxy address and apply a shared bucket. Current rate limiting is in-memory, so it is not an adequate distributed abuse control for multi-instance traffic.

## Database migration and catalogue operation

1. Provision PostgreSQL with TLS, encrypted storage, network restrictions, monitoring, backup/PITR, and a private runtime role.
2. Provision a separate migration role with the DDL privileges needed by Prisma; run migrations as a one-off release job, not concurrently from every application replica:

   ```bash
   npm run db:migrate
   ```

   This command uses `DATABASE_URL`. Verify the target before running it. Migrations are forward deployments; take and verify a backup before schema changes. Rollback plans should use a tested restore or a forward corrective migration, not ad-hoc schema edits.

3. If catalogue initialization/refresh is authorized, run `npm run db:import` as a one-off job with network access to the pinned archive and DB access. It checksum-verifies data and imports transactionally. The source archive has no license file: resolve usage/redistribution rights before production use. Do not put the archive in the public Git repository or build image.
4. Start API, MCP, and web only after migration and required catalogue initialization succeed. Confirm counts/audit output and app readiness.

## Backup and recovery

- Configure automated encrypted database backups and point-in-time recovery at the database provider; set retention and recovery-point/recovery-time objectives with the service owner.
- Store backup credentials and encryption keys separately from the database and application.
- Schedule restore drills to an isolated database and verify migrations, users, catalogue, carts/orders, and application connectivity. Backups that have not been restored are not considered verified.
- For manual diagnostic exports, use a protected destination and a DB URL from the secret manager, for example:

  ```bash
  pg_dump --format=custom --no-owner --no-acl \
    --dbname="$DATABASE_URL" --file=twiggy-backup.dump
  ```

  Encrypt and move the file to approved backup storage immediately; do not commit it or leave it in a build workspace. A restore test must target a disposable database, never the active development/production DB. Local `docker compose down -v` deletes the named local database volume and is not a backup/restore procedure.

## Observability and health

- API `GET /health`: liveness; `GET /ready`: executes `SELECT 1`.
- MCP `GET /health`: liveness; `GET /ready`: executes `SELECT 1`.
- Web `GET /api/health`: web process/configuration liveness only; it does not probe API, MCP, or PostgreSQL.
- Use liveness for restart decisions and readiness for traffic admission. Also alert on failed migrations, auth/eval 4xx/429/5xx, MCP failures, database saturation/latency, and backup age. Do not treat a 200 health response as proof that an end-to-end order flow works.
- Services emit structured logs with request IDs and redaction. Keep authorization, cookies, passwords, token values, confirmation IDs, provider keys, raw sensitive request bodies, and database credentials out of logs. Centralize retention/access control and test redaction after log-pipeline changes.
- The API and MCP have graceful SIGINT/SIGTERM shutdown handlers. Set a platform termination grace period sufficient for in-flight requests.

## Pre-production checklist

- [ ] Legal/data-use approval for the source catalogue and any external display/use.
- [ ] Threat model and independent security review; threat controls do not replace this review.
- [ ] TLS, DNS, host/origin allowlists, secure cookies, reverse-proxy limits, and trusted-proxy behavior verified in the target environment.
- [ ] Separate migration and runtime credentials; DB private networking, encryption, least privilege, and rotation tested.
- [ ] `EVAL_MODE=false`; no test tokens or test secrets; production `AUTH_SECRET` and optional provider secret held in a secret manager.
- [ ] Multi-instance strategy for MCP sessions and distributed rate limits, or a documented and capacity-tested single-instance limit.
- [ ] Backups/PITR, retention, restore drill, and incident ownership verified.
- [ ] Liveness/readiness probes, structured log redaction, alerting, and graceful termination verified.
- [ ] Migration and catalogue one-off jobs run with reviewed target URLs and recorded counts.
- [ ] Build, full tests, real-service browser tests, and smoke tests pass on the release artifact.
- [ ] Review `npm audit` and remediate or formally accept advisories; the current clean-checkout audit reports 4 high-severity Prisma/config/transitive findings with Prisma 8.0.1 as a major-version fix. Resolve npm ESLint peer warnings and the traced Prisma PostgreSQL adapter deprecation warning before release.
- [ ] Live-model and cost claims omitted unless separately evaluated using approved credentials and reported with measured usage.
- [ ] Public API/MCP/web URLs published only after explicit authorization and actual deployment verification.
