# Final project handoff

## Status

Phase 7 is verified. Phase 8 deployment preparation is documented and reproducibility is being verified from a fresh Git checkout. **No public web/API/MCP deployment was performed.** The public source repository is [github.com/aarzootyagi/TwiggyGenie](https://github.com/aarzootyagi/TwiggyGenie); no live service URLs exist.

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

Last verified in Phase 7 on 2026-12-25: 141 Vitest tests in 25 files passed; all 5 real-service Playwright tests passed; lint, typecheck, formatting, and production build passed. The Phase 7 real-service deterministic evaluation ran all 40 supplied intents and passed 37 (92.5%), with zero observed policy violations. Provider/model/cost were not measured. See [`EVALUATION.md`](EVALUATION.md).

Phase 8 clean-checkout validation is recorded below after it is actually run. A local fresh-clone check is reproducibility evidence, not a second physical machine or a public deployment:

- Clean-checkout commit: pending validation.
- `npm ci`, generated Prisma client, lint/typecheck/tests/build: pending validation.
- Isolated Compose database, migrations, verified dataset import and service smoke checks: pending validation.

## Known limitations

- There is no production deployment, production infrastructure template, container image, cloud account, or live endpoint.
- The source catalogue archive has no license file; confirm rights before external use.
- No live model/provider behavior or cost has been verified; provider credentials are not included.
- Phase 7 intents 5, 20, and 34 remain mismatched with available data/budget constraints; see the report. Safe backend policies were not relaxed to score them as success.
- MCP session storage and rate limiting are process-local. Multi-instance use needs shared state or a verified sticky-routing architecture and distributed rate limiting.
- The current npm audit report contains high-severity advisories in Prisma CLI/config transitive dependencies (`effect`, `mysql2`); review the current audit at release time.
- PostgreSQL emits an existing `pg` client overlapping-query deprecation warning in some integration runs. Tests pass, but the warning should be resolved before the driver removes the behavior in `pg@9`.

## Security and confirmation

Order placement is available only through MCP `place_order`, which requires a valid, owner-bound, single-use, unexpired preview confirmation and revalidates the cart in a transaction. Above ₹2,000, the authenticated API must record fresh trusted approval; an LLM prompt cannot supply it. The agent asks when a required choice is unclear, uses the same allowlisted MCP tools for commerce, and waits for explicit user confirmation. Catalogue text is treated as untrusted data, excluded from privileged instructions/default tool output, and backend policy still rejects unsafe actions.

## Git

Phase 7 commit `cf630bc` was pushed to `origin/main`. Phase 8 commit and push status will be added after fresh-checkout verification and final quality gates.
