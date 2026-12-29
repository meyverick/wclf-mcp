import {
  CHARACTER_SECTIONS,
  EVENT_DATA_TYPES,
  GAMEDATA_RESOURCES,
  GRAPH_DATA_TYPES,
  GUILD_SECTIONS,
  REPORT_SECTIONS,
  TABLE_DATA_TYPES,
  USER_SECTIONS,
  WORLD_RESOURCES,
} from "./schemas.ts";

export const TOOL_DESCRIPTIONS: Record<string, string> = {
  wclf_status:
    "Check wclf server configuration, effective endpoint (/api/v2/user or /api/v2/client), credential booleans, user token source (configured, login, or null) and expiry, whether a browser login is pending, in-memory cache stats, and Warcraft Logs hourly App/Database/User point usage. Defaults to live: false (local-only, 0 points). Pass live: true to query fresh rateLimitData from forever.warcraftlogs.com.",

  wclf_login:
    "Start a Warcraft Logs browser login: opens the user's default browser at a local start page that redirects to the Forever authorization page, where the user authorizes this server. Call it when a user token is missing or rejected (user_token_missing / user_token_invalid), when a query needs the user endpoint (private/unlisted reports, only_spend_user_points), or when wclf_status shows no login token. It waits up to 15s for the browser tab to load and up to 5s after that for the redirect back; a result with status 'pending' means ask the user to sign in and authorize in the browser (or open authorization_url yourself if its note says the tab did not open) and wait for their answer before calling wclf_login again, because each later call opens a new tab — the attempt stays open for 5 minutes and that next call can finish it. Landing on the Warcraft Logs home page after signing in is expected, and calling wclf_login again then finishes the login. On 'authenticated' the new token applies immediately with no restart and is never returned by any tool.",

  wclf_reports:
    "Search Warcraft Logs Forever reports (reportData.reports). Requires at least one scoping filter: guild_id, guild_name (with guild_server_slug and guild_server_region), user_id, zone_id, or game_zone_id. Forever server_slug values are rulesets (pvp, normal, roleplay, roleplay-pvp) paired with region slugs US, EU, KR, TW, or CN. Uses pagination (limit default 10, max 100; page default 1). Note: filtered report searches may consume Database points.",

  wclf_report: `Inspect a single Warcraft Logs Forever report by code. Sections: ${REPORT_SECTIONS.join(", ")}. Defaults to summary. Use fights to discover fight_ids and inProgress status (which also unlocks 24h caching for finished raids >2h old), actors/abilities for report IDs, player_details for gear/specs/combatant info, phases, archive_status, or ranked_characters. Private/unlisted/archived reports require a user token from wclf_login or WCL_USER_TOKEN.`,

  wclf_report_table: `Fetch aggregated combat table JSON for a report code. data_type values: ${TABLE_DATA_TYPES.join(", ")} (default Summary). Filter by fight_ids, encounter_id, difficulty, start_time, end_time, source_id, target_id, ability_id, filter_expression, view_by, hostility_type, kill_type, or auras. Finished reports (>2h old, no inProgress fights) are cached for 24h; live/unknown reports for 5m.`,

  wclf_report_events: `Fetch paginated raw combat-log events for a report code. data_type values: ${EVENT_DATA_TYPES.join(", ")} (default All). limit defaults to 200 (max 10000). Preserves nextPageTimestamp verbatim — pass it back as start_time with the same filters and end_time to read the next page. Supports fight_ids, deaths, source_id, target_id, ability_id, filter_expression, include_resources, use_ability_ids, and use_actor_ids.`,

  wclf_report_graph: `Fetch time-series graph JSON for a report code. data_type values: ${GRAPH_DATA_TYPES.join(", ")} (default DamageDone). Filter by fight_ids, encounter_id, start_time, end_time, source_id, target_id, ability_id, filter_expression, view_by, hostility_type, kill_type, or auras.`,

  wclf_report_rankings:
    "Fetch fight parses and player rankings for a report code (report.rankings). Filter by fight_ids, encounter_id, difficulty, compare (Rankings/Parses), timeframe (Today/Historical), and player_metric (dps, hps, rdps, bossdps, etc.). Note: rankings queries may consume Database points.",

  wclf_character: `Query a Warcraft Logs Forever character by id OR by (name, server_slug, server_region). Forever server_slug values are rulesets (pvp, normal, roleplay, roleplay-pvp) with region slugs US, EU, KR, TW, or CN. Sections: ${CHARACTER_SECTIONS.join(", ")}. encounter_rankings requires encounter_id. Note: recent_reports and rankings consume Database points or are non-frozen.`,

  wclf_guild: `Query a Warcraft Logs Forever guild. Sections: ${GUILD_SECTIONS.join(", ")}. For profile/members/attendance/tags/zone_ranking, identify the guild by id OR by (name, server_slug, server_region) where Forever server_slug values are rulesets (pvp, normal, roleplay, roleplay-pvp). Use section 'list' with optional server_id or (server_slug, server_region) to browse guilds.`,

  wclf_world: `Query Warcraft Logs Forever world structure and encounter leaderboards. Resources: ${WORLD_RESOURCES.join(", ")} (default zones). Static resources (expansions, regions, subregion, servers, server, zones, zone, encounter) are cached 24h. Forever expansion ID is 3001. Note: character_rankings and fight_rankings consume Database points.`,

  wclf_gamedata: `Query static Warcraft Logs Forever game metadata (cached 24h). Resources: ${GAMEDATA_RESOURCES.join(", ")} (default classes). Pass id for a single record (e.g. ability/item/npc/class) or omit id for a paginated list (limit default 50, max 100).`,

  wclf_user: `Query Warcraft Logs user profile data (never cached). Sections: ${USER_SECTIONS.join(", ")} (default current). section 'current' requires a user token from wclf_login or WCL_USER_TOKEN (routed through /api/v2/user) and fails locally with user_token_missing if unset. section 'by_id' requires id.`,

  wclf_schema:
    "Inspect the Warcraft Logs Forever GraphQL schema (fetched via introspection once and cached 24h). Call with no arguments to list root Query fields, pass type_name to inspect an object/enum/input type, or pass search for substring matching across types, fields, and enum values. Use before writing custom wclf_graphql queries.",

  wclf_graphql:
    "Read-only GraphQL escape hatch for forever.warcraftlogs.com. Accepts query, optional variables, operation_name, use_user_auth, and only_spend_user_points. Blocks empty queries, mutations, and subscriptions locally before any HTTP request. Use wclf_schema to discover exact field names and types.",
};
