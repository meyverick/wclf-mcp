# Changelog

All notable changes to `wclf-mcp` are documented in this file.

## 0.2.0 — 2026-12-29

- Added `wclf_login` (15 tools now; the only tool not annotated read-only): opens a local start page (`http://127.0.0.1:8765/start`) in the default browser, which forwards to the Warcraft Logs Forever authorization page, and receives the redirect via a temporary loopback listener at `http://127.0.0.1:8765/callback`, giving the running server a user token with no restart. One-time setup: register that exact redirect URI (unchanged) on the API client at https://forever.warcraftlogs.com/api/clients/. The token is kept in memory only — each new server process needs a new login, and sessions open at the same time each need their own — and any refresh token is ignored.
- The call waits up to 15 seconds for the browser tab to load the start page, then up to 5 seconds for the redirect, so a slow login returns `status: "pending"` quickly (signed-in users still finish in one call) with a note to call again only after the user answers, since each later call opens a browser tab: while the same attempt is open (5 minutes) and no redirect has arrived, calling `wclf_login` again reopens the browser via the start page at the same authorization URL — the path that finishes a login after a signed-out user signs in and lands on the Warcraft Logs home page, with no link to copy. A tab that never loads the start page within 15 seconds returns `pending` with a note that it does not seem to have opened and that the user needs the `authorization_url`, and an interrupted call no longer blocks the next call from reopening the tab. Calls made while another call is waiting join it without a new tab, and an outcome that arrived between calls is returned without opening one. Denied logins, a busy port, and rejected exchanges return the new `login_failed` error code and leave the previous token unchanged.
- `wclf_status` now also reports `user_token_source`, `user_token_expires_at`, and `login_pending`; missing/rejected-token errors and hints point to `wclf_login`. A stale configured `WCL_USER_TOKEN` should now be removed, as it otherwise keeps failing data calls until a login succeeds.
- A rejected user token now reports `user_token_invalid` when Forever answers `/api/v2/user` with a JSON HTTP 404 (previously shown as `not_found`), without retry; HTML 404 edge pages are still retried once.

## 0.1.0 — 2026-12-21

- Initial release of `wclf-mcp` (bin `wclf`), a Forever-only MCP server for Warcraft Logs GraphQL v2 (`https://forever.warcraftlogs.com`).
- Hybrid 14-tool surface: `wclf_status`, `wclf_reports`, `wclf_report`, `wclf_report_table`, `wclf_report_events`, `wclf_report_graph`, `wclf_report_rankings`, `wclf_character`, `wclf_guild`, `wclf_world`, `wclf_gamedata`, `wclf_user`, `wclf_schema`, and `wclf_graphql`.
- OAuth 2.0 Client Credentials flow with proactive renewal, single-flight deduplication, and 401 refresh-once.
- Optional `WCL_USER_TOKEN` / `--user-token` with automatic `/api/v2/user` routing, explicit `use_user_auth: false` opt-out, and `@onlySpendUserPoints` directive support.
- Memory-only bounded LRU cache with volatility tiers (24 h static/finished reports, 30 min dynamic, 5 min live/recent reports, uncached user/quota/errors).
- Strict pacing governor (10 req/s, 5 in flight), live `rateLimitData` tracking (App, DB, and User points), transient 5xx/HTML-404 edge retry, and secret-free telemetry.
- Verified live against `https://forever.warcraftlogs.com/api/v2/client` (Expansion `3001` Forever, 99 schema types, 9 classes, 5 regions).
