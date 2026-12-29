# Changelog

All notable changes to `wclf-mcp` are documented in this file.

## Unreleased

- Added `wclf_login` (15 tools now; the only tool not annotated read-only): opens the Warcraft Logs Forever authorization page in the default browser via a temporary loopback listener at `http://127.0.0.1:8765/callback`, and gives the running server a user token with no restart. One-time setup: register that exact redirect URI on the API client at https://forever.warcraftlogs.com/api/clients/. The token is kept in memory only — each new server process needs a new login, and sessions open at the same time each need their own — and any refresh token is ignored.
- A slow login returns `status: "pending"`; calling `wclf_login` again checks the same attempt, which lasts 5 minutes. Denied logins, a busy port, and rejected exchanges return the new `login_failed` error code and leave the previous token unchanged.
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
