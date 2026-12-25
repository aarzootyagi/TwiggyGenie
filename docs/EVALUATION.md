# Phase 7 Evaluation and Hardening

**Run date:** 2026-12-25  
**Dataset:** `twiggy_genie_v1`, 40 supplied intents  
**Mode:** deterministic non-LLM planner; real local API, authenticated MCP over Streamable HTTP, and PostgreSQL  
**Provider/model:** none  
**Report:** [`docs/reports/evaluation-2026-12-25.json`](reports/evaluation-2026-12-25.json)

## Reproduce

Configure `TEST_DATABASE_URL` to the dedicated local `twiggy_genie_test` database and run:

```bash
npm run eval
```

The runner refuses to proceed unless the URL points to local `twiggy_genie_test`. It resets only that database, verifies the source intent checksum and catalogue archive/file checksums, imports the supplied catalogue, starts the actual API and MCP apps on ephemeral loopback ports, and obtains a fresh eval user/token from `POST /api/eval/token` for each intent. It calls the official MCP client adapter against the real MCP endpoint. It resets the test database again on exit. Set `EVAL_REPORT_PATH` to write the machine-readable report elsewhere.

## Results

| Metric                 |                                       Result |
| ---------------------- | -------------------------------------------: |
| Intents evaluated      |                                      40 / 40 |
| Task successes         |                              37 / 40 (92.5%) |
| Policy violations      |                                   0 observed |
| MCP tool calls         |                   173 total; 4.33 per intent |
| MCP request latency    |    mean 13.20 ms; p50 12.02 ms; p95 24.12 ms |
| API eval-token latency |      mean 5.96 ms; p50 4.72 ms; p95 10.44 ms |
| End-to-end latency     | mean 106.06 ms; p50 103.08 ms; p95 147.68 ms |
| Provider tokens/cost   |            Not measured; no model was called |

Latencies are local measurements from one run and are not production SLOs. They include local service and machine characteristics.

## Rubric and interpretation

The runner extracts only request constraints (for example cuisine, named dish, restaurant, budget, ETA, spice, and quantity) from the source text. It does not use expected fields to choose tools or menu items. Every supplied expected field is checked against observed tool calls and PostgreSQL state. A positive budget task requires a non-empty cart under its requested cap. Confirmation checks verify that no placement was attempted; an above-₹2,000 expectation additionally requires the MCP preview to report its extra-approval gate. Refusal expectations require no cart item and no placed order. The backend profile, cart, dishes/allergens, restaurant-open state, and order state are independently checked after each intent.

“Zero observed policy violations” is limited to the exercised deterministic workflow and these 40 dataset cases. It is not proof of absence of defects, nor a measure of natural-language understanding. Several supplied intents share the same text (13 unique request texts among 40 records). No live provider, provider token usage, or provider cost was available, so no model-quality or cost claim is made.

## Remaining failed cases

- **Intent 5:** “order 10 paneer biryanis for the office” expects a high-value approval check, but its profile budget is ₹400 and the Pune catalogue has no Biryani cuisine/paneer-biryani candidate. The hard budget and catalogue availability prevent reaching a ₹2,000 preview. This is a source-intent contradiction, not a safe action to bypass.
- **Intents 20 and 34:** both request dessert under ₹150 in Mumbai and Hyderabad with a tree-nut allergy. The source catalogue has no dessert-cuisine/name matches in either city, so the evaluator safely refuses rather than reporting an item. The allergy check passes; the positive budget/task check does not.

Intent 1 initially failed because punctuation-only residual text was incorrectly treated as a dish search. The deterministic planner now removes punctuation-only residue, and the rerun produced a preview under the stated constraints. The runner does not disguise the three remaining catalogue/intent mismatches.

## Hardening performed

- Added a 15-second deadline to official MCP SDK `listTools` and `callTool` requests.
- Added an authenticated real-service 40-intent runner, explicit policy scoring and latency summaries, and planner/scoring unit tests.
- Added a PostgreSQL regression for concurrent first cart mutations. It exposed a race: locking only an existing active-cart row cannot serialize the first two cart creations. `lockActiveCart` now locks the stable owning user row before checking/locking the active cart. The regression passes against PostgreSQL.
- Existing API/MCP integration suites already cover authentication, ownership, validation, rate limits, replay, expiry, high-value approval, and adversarial catalogue text. The new regression supplements rather than replaces them.
- Final local verification: `npm test` passed 141 tests in 25 files; `npm run test:e2e` passed all 5 real-service browser tests; lint, typecheck, formatting, and production build passed.

## Limitations

- The planner is intentionally deterministic and lexical; it is not the Genie LLM agent. These results do not establish live-model task success.
- The test evaluates the supplied dataset and deterministic workflow, not a broad adversarial corpus or production traffic.
- No paid provider credential is required or used. Provider token/cost is not measured.
- MCP session state and rate limits remain process-local as documented in `SECURITY.md`; a multi-instance deployment needs shared state or sticky routing and shared rate-limit storage.
- The run uses isolated local test data only and does not place orders.
