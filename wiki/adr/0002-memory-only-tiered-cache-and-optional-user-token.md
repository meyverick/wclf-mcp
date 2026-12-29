---
okf_version: "0.2"
type: ADR
title: "ADR 0002: Memory-Only Tiered Cache and Optional User Token"
status: accepted
date: 2026-12-21
---

# ADR 0002: Memory-Only Tiered Cache and Optional User Token

> Partially superseded by [ADR 0003: Browser Login for the User Token](0003-browser-login.md): its "no built-in browser login" stance no longer applies. The tiered cache and the configured-token routing below remain in force.

## Context

Standard Warcraft Logs Forever API clients are capped at 1,000 App points/hour and 250 Database points/hour. Meanwhile, the server must remain a zero-state stdio executable like `foreverdb-mcp` and `wowf-mcp`, without embedding a local browser OAuth callback server or managing on-disk cache files.

## Decision

- Use a bounded (500-entry) in-memory LRU cache with volatility tiers: 24 h for static `gameData`/`worldData`, `wclf_schema`, and finished reports (>2 h old, no `inProgress` fights); 30 min for dynamic entities, leaderboards, and custom queries; 5 min for live or unknown-status reports; uncached for errors, `wclf_user`, and `rateLimitData`.
- Support optional pre-obtained `WCL_USER_TOKEN` / `--user-token`. When configured, automatically route through `/api/v2/user` (unlocking private reports and bonus User Points) with per-call `use_user_auth: false` opt-out and optional `only_spend_user_points: true`.

## Consequences

- Zero files written to disk and zero background auth listeners.
- Repeat questions about the same raid session cost zero additional points.
- Private logs work seamlessly when a user provides their own token.
