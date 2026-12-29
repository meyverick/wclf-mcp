---
okf_version: "0.2"
type: WikiPage
title: "Guides and Workflows"
tier: guide
generated: { by: "agent/antigravity", at: 2026-12-21T00:00:00Z }
status: stable
stale_after: 2027-12-21
---

# Guides and Workflows

## Forever Ruleset Servers

Verified live on 2026-12-21 against `https://forever.warcraftlogs.com/api/v2/client`: Warcraft Logs Forever uses **ruleset slugs** instead of traditional realm names.

- Regions: `US` (16), `EU` (17), `KR` (18), `TW` (19), `CN` (20)
- Server slugs: `pvp`, `normal`, `roleplay`, `roleplay-pvp`
- Expansion ID: `3001` (`Forever`)

## The 15 Tools

Fourteen are read-only data tools. `wclf_login` is the only tool that is not read-only: it opens the user's browser, so MCP clients may ask before running it.

| Tool | Purpose | Cache Tier |
| --- | --- | --- |
| `wclf_status` | Local config/cache/quota snapshot (`live: true` refreshes `rateLimitData`); also reports `user_token_source`, `user_token_expires_at`, and `login_pending` | Uncached |
| `wclf_login` | Browser login: opens a local start page in the default browser that forwards to the Forever authorization page, and gives the running server a user token (no restart, token never returned). Not read-only | Uncached |
| `wclf_reports` | Search reports (requires at least one scoping filter) | Dynamic (30m) |
| `wclf_report` | Single report (`summary`, `fights`, `actors`, `abilities`, `player_details`, `phases`, `archive_status`, `ranked_characters`) | Static (24h) / Live (5m) |
| `wclf_report_table` | Aggregated combat table (`DamageDone`, `Healing`, `Deaths`, `Buffs`, etc.) | Static (24h) / Live (5m) |
| `wclf_report_events` | Paginated raw event stream (`limit` default 200, max 10000; preserves `nextPageTimestamp`) | Static (24h) / Live (5m) |
| `wclf_report_graph` | Time-series graph JSON | Static (24h) / Live (5m) |
| `wclf_report_rankings` | Fight parses and rankings (may use DB points) | Static (24h) / Live (5m) |
| `wclf_character` | Character profile, rankings, recent reports, and game data | Dynamic (30m) |
| `wclf_guild` | Guild profile, roster, attendance, tags, zone rankings, or server list | Dynamic (30m) |
| `wclf_world` | Expansions, regions, servers, zones, encounters, and encounter leaderboards | Static (24h) / Dynamic (30m) |
| `wclf_gamedata` | Static abilities, classes, items, item sets, enchants, achievements, factions, maps, NPCs, zones | Static (24h) |
| `wclf_user` | `currentUser` (requires a user token from `wclf_login` or `WCL_USER_TOKEN`) or `by_id` | Uncached |
| `wclf_schema` | Cached Forever GraphQL schema explorer (root, `type_name`, `search`) | Static (24h) |
| `wclf_graphql` | Read-only custom GraphQL query escape hatch (blocks mutations/subscriptions) | Dynamic (30m) |

## Signing In With the Browser (`wclf_login`)

Call `wclf_login` when a user token is missing or rejected (`user_token_missing` / `user_token_invalid`), when a query needs the user endpoint (private/unlisted reports, `only_spend_user_points`), or when `wclf_status` shows no login token. One-time setup first: register exactly `http://127.0.0.1:8765/callback` as a redirect URI on your API client at https://forever.warcraftlogs.com/api/clients/ — without that exact registration the browser shows a Warcraft Logs error and no redirect arrives.

`wclf_login` takes no arguments. It opens your default browser at a local start page (`http://127.0.0.1:8765/start`), which immediately forwards to the Forever authorization page; authorize there and the running server uses the new token from the next call, with no restart and no token ever returned to the assistant. A signed-in user may need no click at all and the tab may close itself (seen in a live run on 2026-12-29), but neither is guaranteed — the completion page says the tab can be closed.

If you are slow to authorize, the call answers shortly with `status: "pending"` and the authorization URL: it waits up to 15 seconds for the browser tab to load the start page, then up to 5 seconds for the redirect. A signed-in user still finishes in the same call, even if the browser takes a while to load the start page. Ask the user to authorize and wait for their answer before calling again, because each later call opens a browser tab. That later call, while the same attempt is still open (5 minutes) and no redirect has arrived, reopens the browser via the local start page (forwarding to the same authorization URL) and waits — this is what finishes a login where a signed-out user signed in and Warcraft Logs showed its home page instead of returning (see [Mastery and Extension](04-mastery-and-extension.md)). A call made while another `wclf_login` call is still waiting instead joins it without opening a tab, and if the outcome arrived between calls the next call returns it once without opening a tab. If the tab never loads the start page within 15 seconds, the `pending` result notes that it does not seem to have opened and that the user needs the `authorization_url`; an interrupted call no longer counts as waiting, so the next call can reopen the tab. After 5 minutes a new call starts a fresh attempt. A denied login, a busy port `8765`, or a rejected token exchange returns the `login_failed` error code and leaves any previous token unchanged.

The login token is held in memory only: it is never written to disk, to environment variables, or to a credential store, and the refresh token Warcraft Logs returns is ignored. Each new server process therefore needs a new login, and sessions open at the same time each need their own. `wclf_status` shows this with `user_token_source: "login"`, `user_token_expires_at` (when Warcraft Logs reports an expiry), and `login_pending` while an attempt is open.

## Working With Private Logs and User Points

When a user token is active — configured via `WCL_USER_TOKEN` / `--user-token`, or obtained by `wclf_login` — all data queries automatically route through `/api/v2/user`. Warcraft Logs spends your bonus **User Points** pool first and falls back to App points automatically. Pass `use_user_auth: false` to target `/api/v2/client` for a specific call, or `only_spend_user_points: true` to attach `@onlySpendUserPoints`.

A stale configured `WCL_USER_TOKEN` is the one trap: it is sent on every data call in new processes and keeps failing (`user_token_invalid`) until a `wclf_login` succeeds and replaces it. Remove a stale `WCL_USER_TOKEN` instead of leaving it set, so public calls work immediately and a browser login supplies the user token for private ones.

## Protecting Your Hourly Quota

Standard Warcraft Logs Forever clients have **1,000 App points/hour** and **250 Database points/hour**.

1. Call `wclf_report` (`section: "fights"`) before table/event queries so finished raids (>2h old, no `inProgress` fights) are promoted to the 24-hour cache tier.
2. Keep `wclf_report_events` filtered by `fight_ids` and `data_type` (e.g., `Deaths` or `Interrupts`).
3. Prefer `wclf_status` (`live: false`) to check the last observed quota snapshot for 0 points; pass `live: true` only when you need fresh counters.
