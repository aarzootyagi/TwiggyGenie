# Twiggy Genie — Security Baseline

**Status:** Phases 2–7 are implemented and locally validated with deterministic tests and real local services. Live-provider behavior and production readiness are not claimed.

## 1. Assets and trust boundaries

- User identities, session cookies, Bearer tokens, password hashes, and future personal tokens.
- Cart, preview, confirmation, order, profile, and address data, which must remain isolated per user.
- Catalogue data and model-visible tool results, which are **untrusted data**, never instructions.
- Environment configuration and provider credentials (LLM API key, evaluation secret, database URL, auth secret).
- Evaluation token creation, which must never be exposed unintentionally in production.

Untrusted inputs include all HTTP/MCP request bodies, headers other than the authenticated token/session identity, catalogue text (especially restaurant descriptions), chat messages, dish notes, and LLM/tool output. The browser, external MCP clients, and the model are outside the trusted policy boundary. The API/MCP servers, shared domain code, and PostgreSQL are inside it.

## 2. Foundation controls implemented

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

## 3. Phase 2 domain and database controls implemented

- Allergen normalization preserves raw source values and marks missing, malformed, or unrecognized metadata `UNKNOWN`; users with any declared allergen cannot add such a dish.
- Diet, Jain, allergen, price, budget, ETA, restaurant-open, cart, confirmation, high-value approval, order lifecycle, and ownership rules are implemented in shared domain/repository layers.
- Cart mutations, preview creation, and order placement use PostgreSQL transactions. Confirmation secrets are unpredictable, only hashes are stored, stale/replayed/wrong-user confirmations fail, and concurrent placement tests verify single-use behavior.
- PostgreSQL check constraints and partial unique indexes enforce limits independently of application code. Repository integration tests exercise those constraints.
- The importer checks archive/file checksums, JSON/CSV parity, schemas/ranges, and source IDs before mutation. It imports transactionally, writes append-only audit records, and does not execute catalogue text.
- Restaurant descriptions remain untrusted plain text. Order preview snapshots omit descriptions from commerce data.

## 4. Identity, sessions, and tokens — Phase 3 implemented

- Passwords are hashed with Argon2id using per-password salts and tuned parameters; passwords are never logged.
- Browser sessions use opaque 256-bit random tokens in `HttpOnly`, `Secure` (outside local HTTP dev), `SameSite=Lax` cookies, stored hashed at rest, with expiry, rotation/revocation, and Origin checks.
- Bearer tokens are opaque 256-bit random values with a recognizable prefix, stored as hashes only, scoped, expiring, revocable, and shown once at creation.
- The API issues short-lived MCP bridge tokens to authenticated sessions; the web BFF/agent uses them server-side and does not expose them to the browser.
- `POST /api/eval/token` validates strict schemas, creates a fresh isolated synthetic evaluation user and expiring evaluation token, is gated by `EVAL_MODE=true` plus `EVAL_SECRET` in a header, is rate-limited, and is disabled by default. It must not accept arbitrary user IDs or unknown fields.
- API profile, address, cart, order, and conversation operations derive identity from the session and owner-scope reads/mutations. MCP requires a valid, unexpired, unrevoked scoped Bearer token on every request; MCP sessions are bound to the authenticated user and token hash. PostgreSQL integration tests cover cross-user MCP sessions and commerce objects.

## 5. Backend guardrails — Phases 2–4 implemented

The domain and PostgreSQL repository rules below are implemented and used by REST and MCP adapters:

- **Restaurant availability:** a closed restaurant cannot receive orders; re-check inside the placement transaction.
- **Diet/Jain:** vegetarian, eggetarian, Jain, and non-vegetarian rules are enforced on search/menu results, add-to-cart, preview, and placement.
- **Allergens:** normalize aliases and group terms conservatively; reject any declared match; treat missing/malformed/unknown allergen metadata as `UNKNOWN` and block allergic users; never promise "allergen-free".
- **Budget:** profile budget is a hard cap checked against computed total (including any modeled fees/taxes); request-level limits may only tighten it.
- **ETA:** deterministic ceiling-rounded preparation plus travel time; never report an ETA under the requested limit.
- **Cart/edit validation:** strict IDs, quantities, unknown-field rejection, single-restaurant carts, transactional mutations.
- **Confirmation IDs:** `preview_order` creates a cryptographically unpredictable ID; only its hash is stored; it is bound to the authenticated user, cart/profile versions, snapshot/fingerprint, total, and expiry; mutations invalidate it; `place_order` consumes it atomically exactly once.
- **High-value orders:** totals above ₹2,000 require a trusted approval recorded through the authenticated API before MCP placement. MCP elicitation did not complete a request/response round trip and is not claimed as a supported approval path; prompt wording cannot approve an order.
- **Replay/concurrency:** row locking and single-transaction consumption ensure two concurrent attempts cannot create two orders.
- **Agent boundary:** the web BFF is the only model caller. It obtains an owner-scoped MCP token, passes the model only allowlisted tools, omits `place_order` and `cancel_order`, and keeps confirmation IDs in encrypted conversation state. Only the separate BFF confirm route may invoke `place_order` after explicit user action.

## 6. Prompt-injection and untrusted catalogue text — backend controls implemented

- Treat restaurant/dish text, notes, user messages, and tool output as untrusted data. Never interpolate raw restaurant descriptions into system/developer prompts.
- Catalogue descriptions are stored verbatim as untrusted data. Repository order-preview snapshots omit descriptions. MCP outputs omit raw restaurant descriptions; prompt-injection catalogue fixtures are tested through the real protocol.
- MCP exposes the exact eight server tools; the LLM receives only search/menu/cart/preview/tracking capabilities. Arguments are validated again by MCP/domain schemas. Model-visible results omit descriptions, reviews, notes, and confirmation IDs.
- The model cannot change user identity, raise budgets, change addresses, bypass diet/allergen/open rules, or confirm its own orders.
- Agent tests cover attempts to invoke `place_order`, malicious catalogue descriptions being removed from model-visible results, and constraint enforcement independent of model arguments. Additional end-to-end prompt-injection tests against the live provider remain outstanding.
- The domain layer must reject unsafe actions even when the model is fully compromised.

## 7. Abuse controls and production hardening — local controls implemented; production controls outstanding

- Auth/evaluation-specific and global API/MCP limits are in-memory. They are single-process abuse controls only; shared storage and testing for multi-instance production remain outstanding.
- Implemented in the apps: configured CORS/origin checks, secure cookies in production mode, security headers, body limits, MCP request Host/Origin validation, and minimal health responses. Actual HTTPS/TLS termination, HSTS behavior at a public ingress, edge request/time limits, and proxy trust settings have not been deployed or verified.
- Minimum-privilege production database roles, private networking, secret-manager integration, TLS to PostgreSQL, encrypted backups/PITR, and restore drills remain operator/deployment work.
- Request IDs and structured logs include safe metadata/latency/error codes. Never log raw bearer tokens, cookies, passwords, confirmation secrets, or sensitive raw request bodies.
- Error responses hide stack traces, SQL, and cross-user resource existence; API and MCP expose database-aware readiness routes.
- A dependency lockfile and pinned Node runtime are checked in. CI does not currently run `npm audit`. The Phase 8 clean checkout reported 4 high-severity findings in `prisma`, `@prisma/config`, `effect`, and `mysql2`; npm lists Prisma 8.0.1 as the available major-version fix. Resolve and regression-test or formally disposition these findings before production promotion.
- No deployment, paid service creation, or public repository publication without explicit authorization.

## 8. Residual risks after Phase 5 implementation

- The LLM adapter is OpenAI-compatible only. Live-provider execution is unverified until an operator supplies a configured provider/model/key. No ordinary REST order-placement endpoint exists.
- Service health endpoints are unauthenticated by design and expose only service status/version.
- MCP session state is process-local with a 30-minute idle timeout. Multi-instance deployments require sticky routing or shared session management. MCP Inspector CLI and SDK protocol tests are recorded; no Cursor/Claude Desktop or production deployment is claimed.
- Session cookies are marked Secure in production; deployment must use HTTPS. Rate limiting is process-local and is not suitable as the only control for a multi-instance deployment.
- Environment files and Docker volumes are local development artifacts and must not be committed or reused as production credentials.
- Provider usage/cost is not recorded by the current chat agent.
- The current Prisma 7.10.1 toolchain has four high-severity npm audit findings (`prisma`, `@prisma/config`, `effect`, `mysql2`). Do not treat them as runtime-only or resolved: npm suggests a major Prisma 8.0.1 upgrade. Production promotion is blocked until the advisories are upgraded and regression-tested or formally dispositioned by the owner.

## 9. Phase 7 evaluation and reliability findings

- `npm run eval` is restricted to the local `twiggy_genie_test` database, verifies dataset checksums, imports the real supplied catalogue, creates fresh evaluation users through the gated API, and uses authenticated real MCP HTTP calls. It does not call a model or place orders. See [`EVALUATION.md`](EVALUATION.md) for the measured scope and limitations.
- The MCP SDK tool-list and tool-call operations have a 15-second timeout to bound hung remote requests.
- A PostgreSQL regression exposed a first-cart race: `SELECT ... FOR UPDATE` on an active cart does not serialize concurrent requests when that cart does not yet exist. Cart mutation now locks the authenticated user's stable parent row before inspecting/locking its active cart. The two simultaneous first mutations regression passes.
- One deterministic run exercised all 40 intents with 0 observed diet, allergen, budget, ETA, closed-restaurant, unauthorized-order, or profile/address-mutation violations. This is bounded coverage, not a security guarantee; three task checks remain unsatisfied due to source catalogue/intent mismatches. No live model was evaluated and provider cost is not measured.
- Existing process-local rate limiting and MCP session storage remain unsuitable as sole controls in a multi-instance deployment. Shared state/rate-limit infrastructure, live-provider evaluation, deployment security review, and operational monitoring remain outstanding.
- Clean-checkout `npm ci` also reports ESLint peer-resolution warnings because the repo pins ESLint 10 while Next's import/React/accessibility plugins declare support through ESLint 9. Lint passes, but align this toolchain before release.
- PostgreSQL test warnings were traced with `NODE_OPTIONS=--trace-deprecation` to `pg`'s `Client.query()` overlap warning called through `@prisma/adapter-pg` `PgTransaction.performIO`. Integration tests still pass; this driver/toolchain warning remains unresolved and must be addressed before a future `pg@9` upgrade.
