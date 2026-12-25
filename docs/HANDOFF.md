# Final project handoff

## Status

Phase 7 is verified. Phase 8 clean-checkout reproducibility and local handoff are verified. The public deployment criterion is unmet: **no public web/API/MCP deployment was performed.** The public source repository is [github.com/aarzootyagi/TwiggyGenie](https://github.com/aarzootyagi/TwiggyGenie); no live service URLs exist.

## Local commands

```bash
npm ci
cp .env.example .env          # set independent private AUTH_SECRET/EVAL_SECRET values
docker compose up -d db
npm run db:migrate
npm run db:migrate:test
npm run db:import
npm run dev
```

Quality gates:

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
npm run build
npm run eval
```

The root setup guide is [`SETUP.md`](SETUP.md); runtime/deployment assumptions and the preproduction checklist are [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Verification record

Last verified in Phase 7 on 2026-12-25: 142 Vitest tests in 25 files passed; all 5 real-service Playwright tests passed; lint, typecheck, formatting, and production build passed. The Phase 7 real-service deterministic evaluation ran all 40 supplied intents and passed 37 (92.5%), with zero observed policy violations. Provider/model/cost were not measured. See [`EVALUATION.md`](EVALUATION.md).

Phase 8 clean-checkout validation ran from a fresh shallow clone of public `origin/main` at `1eab9ff` on 2026-12-25. This is a clean checkout on the same host, not a second physical machine or a public deployment.

- `npm ci` succeeded and generated Prisma Client 7.10.1. It reported npm peer-resolution warnings (ESLint 10 versus Next plugin peer ranges through ESLint 9) and 4 high-severity audit findings.
- The isolated Compose project `twiggy-phase8-clean` used its own `twiggy_phase8_clean_pgdata` volume and host port 55433. Both development and test databases accepted all 4 migrations. The existing development Compose project/volume was not used or reset.
- `npm run db:import` fetched and checksum-verified the source archive from the documented URL and imported 6 cities, 120 restaurants, 3,000 dishes, 3,133 allergen links, and 0 warnings.
- `npm run dev` started all three apps. Web `/api/health`, API `/health` and `/ready`, and MCP `/health` and `/ready` all returned HTTP 200.
- On that checkout: `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build`, `npm test` (142 tests in 25 files), `npm run test:e2e` (5 tests), and `npm run eval` (40 intents, 37 passed, zero observed policy violations) succeeded.
- The evaluator also succeeded with only the downloaded zip present: it read the intents from the checksum-verified archive, without requiring a pre-extracted local source directory.
- `npm audit` reported 4 high-severity findings in `prisma`, `@prisma/config`, `effect`, and `mysql2`; npm reports the available Prisma remediation as major version 8.0.1. This requires a tested upgrade or documented security disposition before production promotion.

## Known limitations

- There is no production deployment, production infrastructure template, container image, cloud account, or live endpoint.
- The source catalogue archive has no license file; confirm rights before external use.
- No live model/provider behavior or cost has been verified; provider credentials are not included.
- Phase 7 intents 5, 20, and 34 remain mismatched with available data/budget constraints; see the report. Safe backend policies were not relaxed to score them as success.
- MCP session storage and rate limiting are process-local. Multi-instance use needs shared state or a verified sticky-routing architecture and distributed rate limiting.
- `npm ci` emits ESLint peer-range warnings. Lint passes, but align/upgrade ESLint and Next's lint plugins before release.
- `npm audit` reports 4 high-severity findings in Prisma/Prisma config/transitive dependencies (`effect`, `mysql2`). A Prisma 8.0.1 major upgrade is the current suggested fix; do not blindly force-upgrade, but block production promotion until remediated and regression-tested or formally accepted by the owner.
- PostgreSQL emits an existing `pg` client overlapping-query deprecation warning in some integration runs. Tests pass, but the warning should be resolved before the driver removes the behavior in `pg@9`.

## Security and confirmation

Order placement is available only through MCP `place_order`, which requires a valid, owner-bound, single-use, unexpired preview confirmation and revalidates the cart in a transaction. Above ₹2,000, the authenticated API must record fresh trusted approval; an LLM prompt cannot supply it. The agent asks when a required choice is unclear, uses the same allowlisted MCP tools for commerce, and waits for explicit user confirmation. Catalogue text is treated as untrusted data, excluded from privileged instructions/default tool output, and backend policy still rejects unsafe actions.

## Git

Phase 7 commit `cf630bc` and Phase 8 commits `54466ef`, `036e00e`, `c7f6e80`, `c29bd33`, and `1eab9ff` are pushed to `origin/main`. Final documentation/verification commit: pending.
