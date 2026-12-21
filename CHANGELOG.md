# Changelog

All notable changes to `wclf-mcp` are documented in this file.

## 0.1.0 — 2026-12-21

- Initial release of `wclf-mcp` (bin `wclf`), a Forever-only MCP server for Warcraft Logs GraphQL v2 (`https://forever.warcraftlogs.com`).
- Hybrid 14-tool surface: `wclf_status`, `wclf_reports`, `wclf_report`, `wclf_report_table`, `wclf_report_events`, `wclf_report_graph`, `wclf_report_rankings`, `wclf_character`, `wclf_guild`, `wclf_world`, `wclf_gamedata`, `wclf_user`, `wclf_schema`, and `wclf_graphql`.
- OAuth 2.0 Client Credentials flow with proactive renewal, single-flight deduplication, and 401 refresh-once.
- Optional `WCL_USER_TOKEN` / `--user-token` with automatic `/api/v2/user` routing, explicit `use_user_auth: false` opt-out, and `@onlySpendUserPoints` directive support.
- Memory-only bounded LRU cache with volatility tiers (24 h static/finished reports, 30 min dynamic, 5 min live/recent reports, uncached user/quota/errors).
- Strict pacing governor (10 req/s, 5 in flight), live `rateLimitData` tracking (App, DB, and User points), transient 5xx/HTML-404 edge retry, and secret-free telemetry.
- Verified live against `https://forever.warcraftlogs.com/api/v2/client` (Expansion `3001` Forever, 99 schema types, 9 classes, 5 regions).
