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

## The 14 Tools

| Tool | Purpose | Cache Tier |
| --- | --- | --- |
| `wclf_status` | Local config/cache/quota snapshot (`live: true` refreshes `rateLimitData`) | Uncached |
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
| `wclf_user` | `currentUser` (requires `WCL_USER_TOKEN`) or `by_id` | Uncached |
| `wclf_schema` | Cached Forever GraphQL schema explorer (root, `type_name`, `search`) | Static (24h) |
| `wclf_graphql` | Read-only custom GraphQL query escape hatch (blocks mutations/subscriptions) | Dynamic (30m) |

## Working With Private Logs and User Points

When `WCL_USER_TOKEN` is set, all data queries automatically route through `/api/v2/user`. Warcraft Logs spends your bonus **User Points** pool first and falls back to App points automatically. Pass `use_user_auth: false` to target `/api/v2/client` for a specific call, or `only_spend_user_points: true` to attach `@onlySpendUserPoints`.

## Protecting Your Hourly Quota

Standard Warcraft Logs Forever clients have **1,000 App points/hour** and **250 Database points/hour**.

1. Call `wclf_report` (`section: "fights"`) before table/event queries so finished raids (>2h old, no `inProgress` fights) are promoted to the 24-hour cache tier.
2. Keep `wclf_report_events` filtered by `fight_ids` and `data_type` (e.g., `Deaths` or `Interrupts`).
3. Prefer `wclf_status` (`live: false`) to check the last observed quota snapshot for 0 points; pass `live: true` only when you need fresh counters.
