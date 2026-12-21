---
okf_version: "0.2"
type: WikiPage
title: "Mastery and Extension"
tier: master
generated: { by: "agent/antigravity", at: 2026-12-21T00:00:00Z }
status: stable
stale_after: 2027-12-21
---

# Mastery and Extension

## Development Commands

- `bun install` — install dependencies
- `bun test` — run unit, contract, and stdio smoke tests (offline)
- `bun run typecheck` — strict TypeScript check
- `bun run lint` — Biome format and lint check
- `bun run live` — run live verification against `https://forever.warcraftlogs.com` (requires `WCL_CLIENT_ID` and `WCL_CLIENT_SECRET`)
- `./scripts/check.sh` — full six-slot pre-push gate (`--quick` skips clean clone and smoke)

## Failure Matrix

| Symptom | Most Likely Cause | Resolution |
| --- | --- | --- |
| `user_token_missing` | Called `wclf_user` (`current`) or `only_spend_user_points: true` without `WCL_USER_TOKEN` | Export `WCL_USER_TOKEN` or omit `only_spend_user_points` |
| `user_token_invalid` | Expired or revoked user access token on `/api/v2/user` | Supply a fresh `WCL_USER_TOKEN` |
| `not_found` on character/guild | Used a traditional realm name instead of a Forever ruleset slug | Use `pvp`, `normal`, `roleplay`, or `roleplay-pvp` with region `US`/`EU`/`KR`/`TW`/`CN` |
| `rate_limit` | Hourly App (`1000/hr`) or Database (`250/hr`) cap hit | Call `wclf_status` (`live: true`) for reset timing; rely on cached report queries |
| `graphql_error` on `wclf_graphql` | Unknown field or invalid argument name | Inspect exact Forever types via `wclf_schema` |

## Release Process

Releases are published via `.github/workflows/release.yml` when a `v*` tag is pushed. The published artifact is source (`bin` points directly at `src/main.ts`), requiring no build step on Bun.
