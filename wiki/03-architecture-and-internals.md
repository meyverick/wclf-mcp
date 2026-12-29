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

1. **Endpoint routing**: routes to `/api/v2/user` when a user token is active — configured via `WCL_USER_TOKEN` / `--user-token` or obtained by `wclf_login` (unless `use_user_auth: false`), otherwise `/api/v2/client`. Fails fast with `user_token_missing` if `only_spend_user_points: true` has no active user token. `Upstream` owns the active token, its source (`configured` or `login`), and its known expiry; a successful login swaps the token, empties the response cache and quota snapshot, and responses to requests started before the swap are not cached.
2. **Tiered memory cache**: checks the bounded 500-entry LRU `Map` keyed by endpoint, directive, operation name, normalized query, and canonical variables.
3. **Governor**: strict token bucket (`10 req/s`, capacity 1) plus semaphore (`5` in flight).
4. **Auth & retry**: single-flight Client Credentials token cache (`https://forever.warcraftlogs.com/oauth/token`, renewed 60s early); one 401 refresh-retry for app tokens; no retry on user-token rejection (401/403, or a non-HTML 404 from `/api/v2/user`); one 429 retry when `Retry-After <= 10s`; one 500 ms retry on 5xx or cold-token HTML 404 edge responses; 15 s request timeout.
5. **Quota & completion tracking**: captures `rateLimitData` snapshots whenever returned, and opportunistically records report `endTime` / `inProgress` state to promote finished raids (>2h old) from 5 m (`live`) to 24 h (`static`).
6. **Error classification & telemetry**: preserves partial `{ data, errors }`, maps fatal GraphQL errors and null single-entity results to structured JSON `{ error: { code, message, status?, hint?, graphqlErrors? } }` (codes include `login_failed` for a denied, unreachable, or rejected browser login), and logs one secret-free JSON telemetry line to stderr.

## Browser Login Flow

`src/login.ts` owns the single open login attempt. `wclf_login` (the only tool not annotated read-only) listens on the loopback address only at `http://127.0.0.1:8765/callback`, opens the default browser at the local start page `http://127.0.0.1:8765/start` carrying an unguessable key for the attempt, which redirects to `https://forever.warcraftlogs.com/oauth/authorize` with the client ID, that redirect URI, `response_type=code`, and a fresh unpredictable `state` (the redirect is served with no-cache/no-referrer headers), and exchanges the returned code at `/oauth/token` using the existing client credentials. A request to `/start` with a missing or wrong key is answered with an HTTP error carrying no authorization URL or `state`, and does not count as the tab having loaded. A redirect whose `state` does not match is refused without ending the attempt and without sending any token request. The user must register exactly `http://127.0.0.1:8765/callback` on their API client at https://forever.warcraftlogs.com/api/clients/ beforehand; otherwise Warcraft Logs shows an error page and no redirect arrives.

Because the browser now loads the local start page first, the server knows when the tab exists, so the call waits only up to 15 seconds for the tab to load the start page and then up to 5 seconds for the redirect, then returns `status: "pending"` with the authorization URL; the attempt stays open for 5 minutes. If the redirect has already arrived and the token exchange is still running after those 5 seconds, the call instead waits for the exchange to finish and returns its outcome, not `pending`. The short wait matters because a waiting tool call blocks the agent, which then cannot hear the user say they have signed in — a signed-in user still finishes in the same call, even if the browser is slow to load the start page. If the start page is not requested within 15 seconds, the `pending` result notes that the tab does not seem to have opened and that the user needs the `authorization_url`; a cancelled call stops counting as waiting, so the next call can reopen the tab. The `pending` result tells the agent to call again only after the user answers, since each later call opens a tab. A call made while another call is still waiting joins it without opening a tab. A call made after a `pending` result, while the attempt is open and no redirect has arrived, reopens the browser via the local start page (forwarding to the same authorization URL, same `state`) and waits; if a success or failure arrived between calls, it is instead returned once without opening a tab. After expiry a new call starts a fresh attempt. Reopening exists because a user who was signed out sees the Warcraft Logs home page after signing in instead of being returned to the authorization request, and the server cannot see that tab — reopening the same URL completes the same attempt with no link for the user to copy. On success the result is `status: "authenticated"` with `expires_at` when Warcraft Logs reports one; a failure returns `login_failed` (denied access, busy port, rejected exchange) and leaves the previous token unchanged. The completion page reports success or failure, says the tab can be closed, tries to close it, and is served with no-store/no-referrer headers and no token or code. In the live run recorded on 2026-12-29, `expires_in` was 31104000 seconds (360 days) and a signed-in user needed no click and the tab closed itself; neither the click-free path nor tab closing is guaranteed, and the returned refresh token is deliberately ignored. The listener and its timers exist only while an attempt is open and never keep the server process alive after the MCP client disconnects. The token lives in memory only: a new server process starts with no login token, and concurrently open sessions each need their own login.

## Read-Only GraphQL Guard

`src/graphql-guard.ts` provides a zero-dependency lexical scanner that strips GraphQL comments and string/block-string literals, rejects empty queries, `mutation`, and `subscription` operations locally, and safely attaches `@onlySpendUserPoints` when requested. Combined with Warcraft Logs Forever's natively read-only schema (`mutationType: null`, `subscriptionType: null`), mutations cannot execute.

## Source Map

- `src/main.ts` — CLI entrypoint and stdio MCP transport
- `src/config.ts` — flag/env parsing, Forever-only default host, `--help`
- `src/server.ts` — 15-tool registration (14 read-only data tools plus `wclf_login`), annotations, JSON wrapping
- `src/login.ts` — browser login: loopback listener on port 8765 (`/start` forwarding page, key required, and `/callback`), `state` check, code exchange (a slow exchange is finished, not reported `pending`), 15 s tab-load + 5 s redirect wait / `pending`, 5-minute attempt, completion page
- `src/schemas.ts` — Zod input schemas and exact Forever GraphQL enums
- `src/queries.ts` — pure GraphQL query builders
- `src/descriptions.ts` — tool descriptions documenting selectors, DB points, and rulesets
- `src/graphql-guard.ts` — read-only lexical guard and directive injection
- `src/schema-tool.ts` — session-cached introspection explorer
- `src/upstream.ts`, `src/auth.ts`, `src/limiter.ts`, `src/cache.ts`, `src/errors.ts`, `src/hints.ts` — transport, resilience, and hygiene core (`upstream.ts` holds the replaceable user token and its source/expiry; `errors.ts` defines `login_failed`)
