# Optional local OpenCode model adapter

## Status and opt-in

This adapter is disabled by default. It is a local-development integration, not a production provider or public endpoint. Enable it only after reviewing the implications below by setting `TWIGGY_OPENCODE_LOCAL=true` in the local web process environment while `NODE_ENV=development`. It cannot be enabled in production. The repository `.env.example` keeps it set to `false`; no personal `.env` belongs in Git.

The integration uses the documented `@opencode/client` 2.6.7 package and `@opencode/client/service` helpers. It calls `Service.discover()` and, if a healthy registered service exists, passes `Service.headers(endpoint)` directly into the client. TwiggyGenie does not inspect, extract, persist, or log the OpenCode service authentication material or provider OAuth credentials. It does not start, stop, or reconfigure OpenCode.

The exact model selector is `providerID: "openai"`, `id: "gpt-6-luna"`, `variant: "medium"`. This is a server-side constant, not user/model-controlled input.

The service URL is checked before client creation and before each HTTP request. Only HTTP(S) URLs with literal IPv4 `127.0.0.0/8` or IPv6 `::1` hosts are accepted; redirects are rejected. Requests have a 30-second timeout and at most two attempts for safe, stateless generation requests. Missing or invalid local service/model state returns a sanitized error.

## Bounded tool bridge

OpenCode's experimental one-shot text endpoint accepts a prompt and model and returns text; it does not expose structured tool calls or token streaming. TwiggyGenie therefore asks for one strict JSON decision:

- `{"kind":"final","text":"..."}`, or
- `{"kind":"tool","name":"...","arguments":{...}}`.

This text is only an untrusted proposal. TwiggyGenie parses one JSON object, rejects extra/unknown fields, accepts only `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, and `track_order`, and validates arguments against the JSON Schema advertised by the authenticated Twiggy MCP server using Ajv. Malformed output and invalid arguments never reach MCP.

Only TwiggyGenie's existing BFF bridge executes a validated request. The BFF obtains its normal per-user MCP token and calls the authenticated Streamable HTTP MCP service; that token is never sent to OpenCode. The model gets no database access, repository access, OpenCode session, OpenCode tools, `place_order`, or `cancel_order`. Profile restrictions and commerce policy remain enforced by Twiggy's MCP/API/domain layers.

`preview_order` remains available only as a preview action. This adapter cannot place or cancel an order. The separate authenticated web confirmation endpoint remains the only placement path, and high-value approval remains mandatory. A model response or JSON decision cannot act as user confirmation.

Each BFF chat request creates a fresh adapter instance and sends only the authenticated conversation's bounded history to OpenCode's stateless generation endpoint. TwiggyGenie does not create or retain OpenCode sessions. Tool results already marked as untrusted remain so in the model prompt. The endpoint is non-streaming, so the web SSE connection emits final model text only after generation completes; tool activity remains reported by the existing web/MCP flow.

## Local data and limitations

When enabled, the current authenticated TwiggyGenie conversation, user message, and bounded MCP results are included in a prompt sent through the existing OpenCode model connection. OpenCode keeps its OAuth credentials and communicates with its configured provider. Review OpenCode and provider retention/plan terms before use. This adapter does not add an API key, provider account, or TwiggyGenie credential copy.

The HTTP API is experimental in OpenCode 2.6.7. A future OpenCode version may change it. Unit tests use a mocked client; a user-approved runtime smoke check also verified the configured model metadata and a real GPT-6 Luna Medium response, plus natural-language search, multi-turn context, and preview against an authenticated MCP service using disposable test data. This does not establish a provider SLA or production readiness. It remains off until the operator opts in.

## Verification

The local-adapter unit tests use a fake OpenCode service/client and generated model decisions. They cover loopback checks, discovery/header delegation, requested model/variant, retry bounds, malformed decisions, schema validation, allowlisting, conversation context, cart actions, preview/high-value behavior, policy-denial grounding, injection resistance, and an unavailable service. The existing API/MCP integration suite remains responsible for real backend policy and authorization checks.
