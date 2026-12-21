---
okf_version: "0.2"
type: WikiPage
title: "Architecture and Internals"
tier: architect
generated: { by: "agent/antigravity", at: 2026-12-21T00:00:00Z }
status: stable
stale_after: 2027-12-21
---

# Architecture and Internals

## Request Pipeline

Every tool call flows through `Upstream.execute()`:

1. **Endpoint routing**: routes to `/api/v2/user` when `WCL_USER_TOKEN` is set (unless `use_user_auth: false`), otherwise `/api/v2/client`. Fails fast with `user_token_missing` if `only_spend_user_points: true` has no active user token.
2. **Tiered memory cache**: checks the bounded 500-entry LRU `Map` keyed by endpoint, directive, operation name, normalized query, and canonical variables.
3. **Governor**: strict token bucket (`10 req/s`, capacity 1) plus semaphore (`5` in flight).
4. **Auth & retry**: single-flight Client Credentials token cache (`https://forever.warcraftlogs.com/oauth/token`, renewed 60s early); one 401 refresh-retry for app tokens; no retry on user-token 401/403; one 429 retry when `Retry-After <= 10s`; one 500 ms retry on 5xx or cold-token HTML 404 edge responses; 15 s request timeout.
5. **Quota & completion tracking**: captures `rateLimitData` snapshots whenever returned, and opportunistically records report `endTime` / `inProgress` state to promote finished raids (>2h old) from 5 m (`live`) to 24 h (`static`).
6. **Error classification & telemetry**: preserves partial `{ data, errors }`, maps fatal GraphQL errors and null single-entity results to structured JSON `{ error: { code, message, status?, hint?, graphqlErrors? } }`, and logs one secret-free JSON telemetry line to stderr.

## Read-Only GraphQL Guard

`src/graphql-guard.ts` provides a zero-dependency lexical scanner that strips GraphQL comments and string/block-string literals, rejects empty queries, `mutation`, and `subscription` operations locally, and safely attaches `@onlySpendUserPoints` when requested. Combined with Warcraft Logs Forever's natively read-only schema (`mutationType: null`, `subscriptionType: null`), mutations cannot execute.

## Source Map

- `src/main.ts` — CLI entrypoint and stdio MCP transport
- `src/config.ts` — flag/env parsing, Forever-only default host, `--help`
- `src/server.ts` — 14-tool registration, read-only annotations, JSON wrapping
- `src/schemas.ts` — Zod input schemas and exact Forever GraphQL enums
- `src/queries.ts` — pure GraphQL query builders
- `src/descriptions.ts` — tool descriptions documenting selectors, DB points, and rulesets
- `src/graphql-guard.ts` — read-only lexical guard and directive injection
- `src/schema-tool.ts` — session-cached introspection explorer
- `src/upstream.ts`, `src/auth.ts`, `src/limiter.ts`, `src/cache.ts`, `src/errors.ts`, `src/hints.ts` — transport, resilience, and hygiene core
