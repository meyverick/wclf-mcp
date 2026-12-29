import type { RateLimitSnapshot } from "./cache.ts";

export const FOREVER_RULESET_HINT =
  "Forever server_slug values are rulesets (pvp, normal, roleplay, roleplay-pvp) paired with region slugs US, EU, KR, TW, or CN — not traditional realm names.";

export const PRIVATE_REPORT_HINT =
  "Private, unlisted, or archived reports require a user token from wclf_login or WCL_USER_TOKEN (routed through /api/v2/user). Archived reports also require appropriate Warcraft Logs account access.";

export const USER_TOKEN_MISSING_HINT =
  "Run wclf_login to sign in in the browser, or set WCL_USER_TOKEN (or pass --user-token) with an OAuth user access token to query /api/v2/user.";

export const USER_TOKEN_INVALID_HINT =
  "The active user token was rejected or expired. Run wclf_login to sign in again, or supply a fresh OAuth user access token via WCL_USER_TOKEN or --user-token.";

export const DB_POINTS_HINT =
  "Warcraft Logs enforces a separate hourly Database-point cap (databaseLimitPerHour) for expensive queries such as rankings and report filtering. Check wclf_status with live: true for reset timing.";

export const ONLY_USER_POINTS_HINT =
  "This query used @onlySpendUserPoints, which requires an active user token from wclf_login or WCL_USER_TOKEN with remaining bonus User Points. Omit only_spend_user_points to allow fallback to App points.";

export const GRAPHQL_SCHEMA_HINT =
  "Use wclf_schema to inspect exact Forever GraphQL root fields, argument names, types, and enum values before retrying wclf_graphql.";

export function formatRateLimitHint(
  snapshot: RateLimitSnapshot | null,
  retryAfterSeconds?: number,
): string {
  const parts: string[] = [
    "Warcraft Logs rate limits reset hourly across App points (limitPerHour) and Database points (databaseLimitPerHour).",
  ];
  if (retryAfterSeconds !== undefined) {
    parts.push(`Upstream Retry-After: ${retryAfterSeconds}s.`);
  }
  if (snapshot) {
    parts.push(
      `Last snapshot: app ${snapshot.pointsSpentThisHour}/${snapshot.limitPerHour} (resets in ${snapshot.pointsResetIn}s), db ${snapshot.databasePointsSpentThisHour}/${snapshot.databaseLimitPerHour}.`,
    );
  }
  parts.push("Call wclf_status with live: true once points reset.");
  return parts.join(" ");
}

export function hintForGraphQLError(tool: string, messages: string[]): string | undefined {
  const joined = messages.join(" ").toLowerCase();
  if (joined.includes("onlyspenduserpoints") || joined.includes("user points")) {
    return ONLY_USER_POINTS_HINT;
  }
  if (joined.includes("database point") || joined.includes("database limit")) {
    return DB_POINTS_HINT;
  }
  if (
    joined.includes("rate limit") ||
    joined.includes("too many points") ||
    joined.includes("out of points")
  ) {
    return formatRateLimitHint(null);
  }
  if (
    joined.includes("permission") ||
    joined.includes("private") ||
    joined.includes("unlisted") ||
    joined.includes("archived") ||
    joined.includes("unauthorized") ||
    joined.includes("access this report")
  ) {
    return PRIVATE_REPORT_HINT;
  }
  if (tool === "wclf_graphql") {
    return GRAPHQL_SCHEMA_HINT;
  }
  return undefined;
}

export function hintForNotFound(tool: string): string | undefined {
  switch (tool) {
    case "wclf_character":
    case "wclf_guild":
      return FOREVER_RULESET_HINT;
    case "wclf_report":
    case "wclf_report_table":
    case "wclf_report_events":
    case "wclf_report_graph":
    case "wclf_report_rankings":
      return `Verify the report code exists on Forever. ${PRIVATE_REPORT_HINT}`;
    case "wclf_world":
      return "Check available Forever IDs with wclf_world resource 'zones' or 'regions' (Expansion 3001).";
    case "wclf_gamedata":
      return "Verify the ID exists in Warcraft Logs Forever gameData.";
    case "wclf_user":
      return "Verify the user ID exists or use section 'current' with a user token from wclf_login or WCL_USER_TOKEN.";
    default:
      return undefined;
  }
}
