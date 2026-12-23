# Twiggy Genie — Security Baseline

**Status:** Phase 1 baseline. Controls marked **planned** are not implemented yet and must be completed in the phases listed in `docs/DEVELOPMENT_PLAN.md`. This is not a claim that the current scaffold is production-ready.

## 1. Assets and trust boundaries

- User identities, session cookies, Bearer tokens, password hashes, and future personal tokens.
- Cart, preview, confirmation, order, profile, and address data, which must remain isolated per user.
- Catalogue data and model-visible tool results, which are **untrusted data**, never instructions.
- Environment configuration and provider credentials (LLM API key, evaluation secret, database URL, auth secret).
- Evaluation token creation, which must never be exposed unintentionally in production.

Untrusted inputs include all HTTP/MCP request bodies, headers other than the authenticated token/session identity, catalogue text (especially restaurant descriptions), chat messages, dish notes, and LLM/tool output. The browser, external MCP clients, and the model are outside the trusted policy boundary. The API/MCP servers, shared domain code, and PostgreSQL are inside it.

## 2. Phase 1 controls implemented

| Control                           | Implementation                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fail-fast environment validation  | `@twiggy/config` validates service env with Zod; errors report variable paths/messages, not secret values                                            |
| Secret separation from source     | `.env` is ignored; `.env.example` contains placeholders only; real local secrets were generated into `.env`                                          |
| Structured logging with redaction | Pino logger redacts authorization, cookies, passwords, tokens, token hashes, confirmation IDs, secrets, and API keys at top level and one level deep |
| Deterministic clock               | `Clock`, `systemClock`, and test-only `FakeClock` avoid sleeps in future policy/simulator tests                                                      |
| Dedicated repository boundary     | A new Git repository is rooted at `TwiggyGenie/`; unrelated Desktop files remain outside it                                                          |
| Dataset isolation                 | `data/source/` is ignored by Git pending license confirmation                                                                                        |
| HTTP hardening baseline           | Fastify `poweredByHeader`/Next header settings, CORS origin restriction on API, body limit defaults, health routes expose minimal status only        |
| CI checks                         | Lint, formatting, strict typecheck, tests, migration, and build run in GitHub Actions without deployment steps                                       |

## 3. Identity, sessions, and tokens — planned

Phase 3 (auth/API) and Phase 4 (MCP):

- Passwords are hashed with Argon2id using per-password salts and tuned parameters; passwords are never logged.
- Browser sessions use opaque 256-bit random tokens in `HttpOnly`, `Secure` (outside local HTTP dev), `SameSite=Lax` cookies, stored hashed at rest, with expiry, rotation/revocation, and Origin checks.
- Bearer tokens are opaque 256-bit random values with a recognizable prefix, stored as hashes only, scoped, expiring, revocable, and shown once at creation.
- The web BFF bridges the session to a short-lived, server-side MCP bridge token scoped to the eight tools. The browser and LLM never receive that token.
- `POST /api/eval/token` validates strict schemas, creates a fresh isolated synthetic evaluation user and expiring evaluation token, is gated by `EVAL_MODE=true` plus `EVAL_SECRET` in a header, is rate-limited, and is disabled by default. It must not accept arbitrary user IDs or unknown fields.
- User identity for every cart/order/conversation query and mutation comes from the authenticated session/token context. No tool argument, chat message, or request body may select another user. Ownership failures return generic not-found/invalid errors without revealing cross-user existence.

## 4. Backend guardrails — planned

These rules are enforced in `packages/domain` and shared by REST and MCP adapters, not only in prompts or UI:

- **Restaurant availability:** a closed restaurant cannot receive orders; re-check inside the placement transaction.
- **Diet/Jain:** vegetarian, eggetarian, Jain, and non-vegetarian rules are enforced on search/menu results, add-to-cart, preview, and placement.
- **Allergens:** normalize aliases and group terms conservatively; reject any declared match; treat missing/malformed/unknown allergen metadata as `UNKNOWN` and block allergic users; never promise "allergen-free".
- **Budget:** profile budget is a hard cap checked against computed total (including any modeled fees/taxes); request-level limits may only tighten it.
- **ETA:** deterministic ceiling-rounded preparation plus travel time; never report an ETA under the requested limit.
- **Cart/edit validation:** strict IDs, quantities, unknown-field rejection, single-restaurant carts, transactional mutations.
- **Confirmation IDs:** `preview_order` creates a cryptographically unpredictable ID; only its hash is stored; it is bound to the authenticated user, cart/profile versions, snapshot/fingerprint, total, and expiry; mutations invalidate it; `place_order` consumes it atomically exactly once.
- **High-value orders:** totals above ₹2,000 require a fresh trusted-channel confirmation (authenticated web UI and/or supported MCP elicitation); prompt wording cannot approve it.
- **Replay/concurrency:** row locking and single-transaction consumption ensure two concurrent attempts cannot create two orders.
- **Agent boundary:** the raw confirmation token stays server-side in web conversations; only the BFF runtime calls MCP `place_order` after explicit user action. The agent never imports domain/database services directly.

## 5. Prompt-injection and untrusted catalogue text — planned

- Treat restaurant/dish text, notes, user messages, and tool output as untrusted data. Never interpolate raw restaurant descriptions into system/developer prompts.
- The default MCP outputs omit free-text restaurant descriptions. If ever shown, they are labeled untrusted catalogue data and escaped by the UI.
- Tool names are allowlisted to the exact eight MCP tools; arguments and results are schema-validated with strict unknown-field rejection and bounded sizes.
- The model cannot change user identity, raise budgets, change addresses, bypass diet/allergen/open rules, or confirm its own orders.
- Adversarial tests cover the eight malicious dataset descriptions, malicious notes/names, direct instruction-override prompts, and tool-argument injection.
- The domain layer must reject unsafe actions even when the model is fully compromised.

## 6. Abuse controls and production hardening — planned/partially implemented

- Separate rate limits for auth, evaluation token creation, MCP requests, catalogue reads, cart mutations, previews, and placements. Local/in-memory limits are insufficient for multi-instance production; use a shared store there.
- HTTPS-only deployment, HSTS, secure headers, strict CORS/origin checks, request body/time limits, MCP origin/host validation per SDK guidance, and minimum-privilege database credentials.
- Request/correlation IDs and structured logs with latency and error codes. Never log raw bearer tokens, cookies, passwords, confirmation secrets, or sensitive raw request bodies.
- Error responses hide stack traces, SQL, and cross-user resource existence; health routes expose minimal status.
- Dependency lockfile, dependency audit, and pinned runtime versions in CI.
- No deployment, paid service creation, or public repository publication without explicit authorization.

## 7. Residual risks in Phase 1

- No authentication, authorization, commerce domain logic, confirmation enforcement, rate limiting, or evaluation endpoint exists yet; the only routes are health/readiness foundations.
- Service health endpoints are unauthenticated by design and expose only service status/version.
- The MCP service exposes no tools yet and does not implement Bearer authentication yet; do not expose it as a commerce endpoint until Phase 4 is complete.
- Environment files and Docker volumes are local development artifacts and must not be committed or reused as production credentials.
- `npm audit` currently reports high-severity advisories in Prisma CLI/config transitive dependencies (`effect` and `mysql2`) for the current Prisma 7.10.1 toolchain. These affect development/migration tooling rather than the PostgreSQL runtime adapter; monitor and upgrade when a compatible fixed release is available.
