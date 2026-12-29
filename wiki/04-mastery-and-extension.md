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
| `user_token_missing` | Called `wclf_user` (`current`) or `only_spend_user_points: true` with no active user token | Run `wclf_login` to sign in in the browser, or export `WCL_USER_TOKEN`; omit `only_spend_user_points` if public data is enough |
| `user_token_invalid` | Expired or revoked user access token on `/api/v2/user` (401/403, or a non-HTML 404 from Forever; often a stale configured `WCL_USER_TOKEN`) | Run `wclf_login` for a fresh token, or remove the stale `WCL_USER_TOKEN` and supply a fresh one |
| `login_failed` | Browser login denied, port `8765` already in use, or the code exchange at `/oauth/token` was rejected | Check the message: re-authorize with `wclf_login`, free port `8765`, or confirm `http://127.0.0.1:8765/callback` is registered exactly on the API client. The previous token is unchanged |
| `wclf_login` returns `pending` | The tab loaded the local start page but no redirect arrived within the following 5 s wait — the user had not authorized yet (not an error) | Ask the user to authorize in the browser and wait for their answer, then call `wclf_login` again within 5 minutes: it reopens the browser via the start page and waits for the same attempt |
| `pending` says the tab does not seem to have opened | The local start page (`http://127.0.0.1:8765/start`) was not requested within 15 seconds — the browser did not open or the tab never loaded (not an error) | Give the user the `authorization_url` from the result to open manually, or call `wclf_login` again to reopen the tab; an interrupted call does not block the next call from reopening it |
| Signed in and landed on the Warcraft Logs home page instead of returning | You were signed out when `wclf_login` started, so signing in dropped the authorization request and no redirect arrived | Tell your assistant you signed in; it calls `wclf_login` again within the 5 minutes — the same attempt reopens the browser tab and completes the login, with no link to copy |
| `not_found` on character/guild | Used a traditional realm name instead of a Forever ruleset slug | Use `pvp`, `normal`, `roleplay`, or `roleplay-pvp` with region `US`/`EU`/`KR`/`TW`/`CN` |
| `rate_limit` | Hourly App (`1000/hr`) or Database (`250/hr`) cap hit | Call `wclf_status` (`live: true`) for reset timing; rely on cached report queries |
| `graphql_error` on `wclf_graphql` | Unknown field or invalid argument name | Inspect exact Forever types via `wclf_schema` |

## Release Process

Releases are published via `.github/workflows/release.yml` when a `v*` tag is pushed. The published artifact is source (`bin` points directly at `src/main.ts`), requiring no build step on Bun.
