import type { z } from "zod";
import type { TieredCache } from "./cache.ts";
import type {
  CharacterInputSchema,
  GameDataInputSchema,
  GuildInputSchema,
  ReportEventsInputSchema,
  ReportGraphInputSchema,
  ReportInputSchema,
  ReportRankingsInputSchema,
  ReportsInputSchema,
  ReportTableInputSchema,
  UserInputSchema,
  WorldInputSchema,
} from "./schemas.ts";
import type { GraphQLRequest } from "./upstream.ts";

function directive(onlySpendUserPoints?: boolean): string {
  return onlySpendUserPoints ? " @onlySpendUserPoints" : "";
}

function buildVarDecls(specs: Array<[name: string, gqlType: string, value: unknown]>): {
  decls: string;
  args: string;
  variables: Record<string, unknown>;
} {
  const declParts: string[] = [];
  const argParts: string[] = [];
  const variables: Record<string, unknown> = {};
  for (const [name, gqlType, value] of specs) {
    if (value !== undefined) {
      declParts.push(`$${name}: ${gqlType}`);
      argParts.push(`${name}: $${name}`);
      variables[name] = value;
    }
  }
  return {
    decls: declParts.length > 0 ? `(${declParts.join(", ")})` : "",
    args: argParts.length > 0 ? `(${argParts.join(", ")})` : "",
    variables,
  };
}

const REPORT_SUMMARY_FIELDS = `
  code
  title
  startTime
  endTime
  visibility
  revision
  segments
  exportedSegments
  zone { id name }
  region { id slug name }
  guild { id name server { id name slug region { slug } } }
  guildTag { id name }
  owner { id name }
  archiveStatus { isArchived isAccessible archiveDate }
`;

const REPORT_FIGHT_FIELDS = `
  id
  name
  encounterID
  originalEncounterID
  startTime
  endTime
  kill
  inProgress
  bossPercentage
  fightPercentage
  difficulty
  size
  averageItemLevel
  lastPhase
  lastPhaseAsAbsoluteIndex
  lastPhaseIsIntermission
  friendlyPlayers
  friendlySpecs
  wipeCalledTime
`;

function recordReportSummaryCompletion(data: unknown, cache: TieredCache): void {
  if (!data || typeof data !== "object") return;
  const r = data as {
    code?: unknown;
    endTime?: unknown;
    fights?: Array<{ inProgress?: boolean }>;
  };
  if (typeof r.code !== "string") return;
  const hasInProgress = Array.isArray(r.fights)
    ? r.fights.some((f) => f && f.inProgress === true)
    : false;
  cache.recordReportState(
    r.code,
    typeof r.endTime === "number" ? r.endTime : undefined,
    hasInProgress,
  );
}

export function buildReportsRequest(input: z.infer<typeof ReportsInputSchema>): GraphQLRequest {
  const { decls, args, variables } = buildVarDecls([
    ["guildID", "Int", input.guild_id],
    ["guildName", "String", input.guild_name],
    ["guildServerSlug", "String", input.guild_server_slug],
    ["guildServerRegion", "String", input.guild_server_region],
    ["guildTagID", "Int", input.guild_tag_id],
    ["userID", "Int", input.user_id],
    ["zoneID", "Int", input.zone_id],
    ["gameZoneID", "Int", input.game_zone_id],
    ["startTime", "Float", input.start_time],
    ["endTime", "Float", input.end_time],
    ["limit", "Int", input.limit],
    ["page", "Int", input.page],
  ]);

  const query = `query Reports${decls}${directive(input.only_spend_user_points)} {
  reportData {
    reports${args} {
      total
      per_page
      current_page
      from
      to
      last_page
      has_more_pages
      data {
        code
        title
        startTime
        endTime
        visibility
        zone { id name }
        guild { id name }
        owner { id name }
      }
    }
  }
}`;

  return {
    tool: "wclf_reports",
    query,
    variables,
    cacheTier: "dynamic",
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["reportData", "reports"],
    onData: (data, cache) => {
      const page = data as { data?: Array<{ code?: string; endTime?: number }> };
      for (const r of page.data ?? []) {
        if (typeof r.code === "string" && typeof r.endTime === "number") {
          cache.recordReportState(r.code, r.endTime, false);
        }
      }
    },
  };
}

export function buildReportRequest(input: z.infer<typeof ReportInputSchema>): GraphQLRequest {
  const reportVars = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
  ]);

  let sectionSelection = REPORT_SUMMARY_FIELDS;
  const extraSpecs: Array<[string, string, unknown]> = [];

  switch (input.section) {
    case "summary":
      sectionSelection = `${REPORT_SUMMARY_FIELDS}`;
      break;
    case "fights": {
      const fv = buildVarDecls([
        ["difficulty", "Int", input.difficulty],
        ["encounterID", "Int", input.encounter_id],
        ["fightIDs", "[Int]", input.fight_ids],
        ["killType", "KillType", input.kill_type],
        ["translate", "Boolean", input.translate],
      ]);
      extraSpecs.push(
        ["difficulty", "Int", input.difficulty],
        ["encounterID", "Int", input.encounter_id],
        ["fightIDs", "[Int]", input.fight_ids],
        ["killType", "KillType", input.kill_type],
        ["translate", "Boolean", input.translate],
      );
      sectionSelection = `code endTime fights${fv.args} { ${REPORT_FIGHT_FIELDS} }`;
      break;
    }
    case "actors": {
      const tv = buildVarDecls([["translate", "Boolean", input.translate]]);
      const av = buildVarDecls([
        ["type", "String", input.actor_type],
        ["subType", "String", input.actor_sub_type],
      ]);
      extraSpecs.push(
        ["translate", "Boolean", input.translate],
        ["type", "String", input.actor_type],
        ["subType", "String", input.actor_sub_type],
      );
      sectionSelection = `code endTime masterData${tv.args} { logVersion gameVersion lang actors${av.args} { id gameID name type subType server petOwner icon } }`;
      break;
    }
    case "abilities": {
      const tv = buildVarDecls([["translate", "Boolean", input.translate]]);
      extraSpecs.push(["translate", "Boolean", input.translate]);
      sectionSelection = `code endTime masterData${tv.args} { logVersion gameVersion lang abilities { gameID name type icon } }`;
      break;
    }
    case "player_details": {
      const pv = buildVarDecls([
        ["difficulty", "Int", input.difficulty],
        ["encounterID", "Int", input.encounter_id],
        ["endTime", "Float", input.end_time],
        ["fightIDs", "[Int]", input.fight_ids],
        ["killType", "KillType", input.kill_type],
        ["startTime", "Float", input.start_time],
        ["translate", "Boolean", input.translate],
        ["includeCombatantInfo", "Boolean", input.include_combatant_info],
      ]);
      extraSpecs.push(
        ["difficulty", "Int", input.difficulty],
        ["encounterID", "Int", input.encounter_id],
        ["endTime", "Float", input.end_time],
        ["fightIDs", "[Int]", input.fight_ids],
        ["killType", "KillType", input.kill_type],
        ["startTime", "Float", input.start_time],
        ["translate", "Boolean", input.translate],
        ["includeCombatantInfo", "Boolean", input.include_combatant_info],
      );
      sectionSelection = `code endTime playerDetails${pv.args}`;
      break;
    }
    case "phases":
      sectionSelection = `code endTime phases { encounterID separatesWipes phases { id name isIntermission } }`;
      break;
    case "archive_status":
      sectionSelection = `code endTime archiveStatus { isArchived isAccessible archiveDate }`;
      break;
    case "ranked_characters":
      sectionSelection = `code endTime rankedCharacters { id canonicalID name classID level server { name slug region { slug } } }`;
      break;
  }

  const all = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
    ...extraSpecs,
  ]);

  const query = `query Report_${input.section}${all.decls}${directive(input.only_spend_user_points)} {
  reportData {
    report${reportVars.args} {
      ${sectionSelection}
    }
  }
}`;

  return {
    tool: "wclf_report",
    query,
    variables: all.variables,
    cacheTier: "live",
    reportCode: input.code,
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["reportData", "report"],
    onData: recordReportSummaryCompletion,
  };
}

function commonFilterSpecs(
  input: Omit<z.infer<typeof ReportTableInputSchema>, "data_type" | "view_by">,
): Array<[string, string, unknown]> {
  return [
    ["abilityID", "Float", input.ability_id],
    ["death", "Int", input.death],
    ["difficulty", "Int", input.difficulty],
    ["encounterID", "Int", input.encounter_id],
    ["endTime", "Float", input.end_time],
    ["fightIDs", "[Int]", input.fight_ids],
    ["filterExpression", "String", input.filter_expression],
    ["hostilityType", "HostilityType", input.hostility_type],
    ["killType", "KillType", input.kill_type],
    ["sourceAurasAbsent", "String", input.source_auras_absent],
    ["sourceAurasPresent", "String", input.source_auras_present],
    ["sourceClass", "String", input.source_class],
    ["sourceID", "Int", input.source_id],
    ["sourceInstanceID", "Int", input.source_instance_id],
    ["startTime", "Float", input.start_time],
    ["targetAurasAbsent", "String", input.target_auras_absent],
    ["targetAurasPresent", "String", input.target_auras_present],
    ["targetClass", "String", input.target_class],
    ["targetID", "Int", input.target_id],
    ["targetInstanceID", "Int", input.target_instance_id],
    ["translate", "Boolean", input.translate],
    ["viewOptions", "Int", input.view_options],
    ["wipeCutoff", "Int", input.wipe_cutoff],
  ];
}

export function buildReportTableRequest(
  input: z.infer<typeof ReportTableInputSchema>,
): GraphQLRequest {
  const reportVars = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
  ]);
  const tableSpecs: Array<[string, string, unknown]> = [
    ["dataType", "TableDataType", input.data_type],
    ["viewBy", "ViewType", input.view_by],
    ...commonFilterSpecs(input),
  ];
  const tv = buildVarDecls(tableSpecs);
  const all = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
    ...tableSpecs,
  ]);

  return {
    tool: "wclf_report_table",
    query: `query ReportTable${all.decls}${directive(input.only_spend_user_points)} {
  reportData {
    report${reportVars.args} {
      table${tv.args}
    }
  }
}`,
    variables: all.variables,
    cacheTier: "live",
    reportCode: input.code,
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["reportData", "report"],
  };
}

export function buildReportEventsRequest(
  input: z.infer<typeof ReportEventsInputSchema>,
): GraphQLRequest {
  const reportVars = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
  ]);
  const eventSpecs: Array<[string, string, unknown]> = [
    ["dataType", "EventDataType", input.data_type],
    ["limit", "Int", input.limit],
    ["includeResources", "Boolean", input.include_resources],
    ["useAbilityIDs", "Boolean", input.use_ability_ids],
    ["useActorIDs", "Boolean", input.use_actor_ids],
    ...commonFilterSpecs(input),
  ];
  const ev = buildVarDecls(eventSpecs);
  const all = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
    ...eventSpecs,
  ]);

  return {
    tool: "wclf_report_events",
    query: `query ReportEvents${all.decls}${directive(input.only_spend_user_points)} {
  reportData {
    report${reportVars.args} {
      events${ev.args} {
        data
        nextPageTimestamp
      }
    }
  }
}`,
    variables: all.variables,
    cacheTier: "live",
    reportCode: input.code,
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["reportData", "report"],
  };
}

export function buildReportGraphRequest(
  input: z.infer<typeof ReportGraphInputSchema>,
): GraphQLRequest {
  const reportVars = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
  ]);
  const graphSpecs: Array<[string, string, unknown]> = [
    ["dataType", "GraphDataType", input.data_type],
    ["viewBy", "ViewType", input.view_by],
    ...commonFilterSpecs(input),
  ];
  const gv = buildVarDecls(graphSpecs);
  const all = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
    ...graphSpecs,
  ]);

  return {
    tool: "wclf_report_graph",
    query: `query ReportGraph${all.decls}${directive(input.only_spend_user_points)} {
  reportData {
    report${reportVars.args} {
      graph${gv.args}
    }
  }
}`,
    variables: all.variables,
    cacheTier: "live",
    reportCode: input.code,
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["reportData", "report"],
  };
}

export function buildReportRankingsRequest(
  input: z.infer<typeof ReportRankingsInputSchema>,
): GraphQLRequest {
  const reportVars = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
  ]);
  const rankSpecs: Array<[string, string, unknown]> = [
    ["compare", "RankingCompareType", input.compare],
    ["difficulty", "Int", input.difficulty],
    ["encounterID", "Int", input.encounter_id],
    ["fightIDs", "[Int]", input.fight_ids],
    ["playerMetric", "ReportRankingMetricType", input.player_metric],
    ["timeframe", "RankingTimeframeType", input.timeframe],
  ];
  const rv = buildVarDecls(rankSpecs);
  const all = buildVarDecls([
    ["code", "String!", input.code],
    ["allowUnlisted", "Boolean", input.allow_unlisted],
    ...rankSpecs,
  ]);

  return {
    tool: "wclf_report_rankings",
    query: `query ReportRankings${all.decls}${directive(input.only_spend_user_points)} {
  reportData {
    report${reportVars.args} {
      rankings${rv.args}
    }
  }
}`,
    variables: all.variables,
    cacheTier: "live",
    reportCode: input.code,
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["reportData", "report"],
  };
}

export function buildCharacterRequest(input: z.infer<typeof CharacterInputSchema>): GraphQLRequest {
  const idSpecs: Array<[string, string, unknown]> =
    input.id !== undefined
      ? [["id", "Int", input.id]]
      : [
          ["name", "String", input.name],
          ["serverSlug", "String", input.server_slug],
          ["serverRegion", "String", input.server_region],
        ];
  const cv = buildVarDecls(idSpecs);

  let sectionSelection = `
    id
    canonicalID
    name
    classID
    level
    hidden
    guildRank
    faction { id name }
    server { id name slug normalizedName region { id slug name } }
    guilds { id name server { slug region { slug } } }
  `;
  const extraSpecs: Array<[string, string, unknown]> = [];

  switch (input.section) {
    case "profile":
      break;
    case "encounter_rankings": {
      const specs: Array<[string, string, unknown]> = [
        ["encounterID", "Int", input.encounter_id],
        ["byBracket", "Boolean", input.by_bracket],
        ["className", "String", input.class_name],
        ["compare", "RankingCompareType", input.compare],
        ["difficulty", "Int", input.difficulty],
        ["includeCombatantInfo", "Boolean", input.include_combatant_info],
        ["includeOtherPlayers", "Boolean", input.include_other_players],
        ["includeHistoricalGraph", "Boolean", input.include_historical_graph],
        ["includePrivateLogs", "Boolean", input.include_private_logs],
        ["metric", "CharacterRankingMetricType", input.metric],
        ["partition", "Int", input.partition],
        ["role", "RoleType", input.role],
        ["size", "Int", input.size],
        ["specName", "String", input.spec_name],
        ["timeframe", "RankingTimeframeType", input.timeframe],
      ];
      const fv = buildVarDecls(specs);
      extraSpecs.push(...specs);
      sectionSelection = `id name server { slug region { slug } } encounterRankings${fv.args}`;
      break;
    }
    case "zone_rankings": {
      const specs: Array<[string, string, unknown]> = [
        ["zoneID", "Int", input.zone_id],
        ["byBracket", "Boolean", input.by_bracket],
        ["className", "String", input.class_name],
        ["compare", "RankingCompareType", input.compare],
        ["difficulty", "Int", input.difficulty],
        ["includePrivateLogs", "Boolean", input.include_private_logs],
        ["metric", "CharacterPageRankingMetricType", input.metric],
        ["partition", "Int", input.partition],
        ["role", "RoleType", input.role],
        ["size", "Int", input.size],
        ["specName", "String", input.spec_name],
        ["timeframe", "RankingTimeframeType", input.timeframe],
      ];
      const fv = buildVarDecls(specs);
      extraSpecs.push(...specs);
      sectionSelection = `id name server { slug region { slug } } zoneRankings${fv.args}`;
      break;
    }
    case "recent_reports": {
      const specs: Array<[string, string, unknown]> = [
        ["limit", "Int", input.limit],
        ["page", "Int", input.page],
      ];
      const fv = buildVarDecls(specs);
      extraSpecs.push(...specs);
      sectionSelection = `id name recentReports${fv.args} { total per_page current_page has_more_pages data { code title startTime endTime zone { id name } } }`;
      break;
    }
    case "game_data": {
      const specs: Array<[string, string, unknown]> = [
        ["specID", "Int", input.spec_id],
        ["forceUpdate", "Boolean", input.force_update],
      ];
      const fv = buildVarDecls(specs);
      extraSpecs.push(...specs);
      sectionSelection = `id name gameData${fv.args}`;
      break;
    }
  }

  const all = buildVarDecls([...idSpecs, ...extraSpecs]);
  return {
    tool: "wclf_character",
    query: `query Character_${input.section}${all.decls}${directive(input.only_spend_user_points)} {
  characterData {
    character${cv.args} {
      ${sectionSelection}
    }
  }
}`,
    variables: all.variables,
    cacheTier: "dynamic",
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["characterData", "character"],
  };
}

export function buildGuildRequest(input: z.infer<typeof GuildInputSchema>): GraphQLRequest {
  if (input.section === "list") {
    const all = buildVarDecls([
      ["serverID", "Int", input.server_id],
      ["serverSlug", "String", input.server_slug],
      ["serverRegion", "String", input.server_region],
      ["limit", "Int", input.limit],
      ["page", "Int", input.page],
    ]);
    return {
      tool: "wclf_guild",
      query: `query GuildList${all.decls}${directive(input.only_spend_user_points)} {
  guildData {
    guilds${all.args} {
      total
      per_page
      current_page
      has_more_pages
      data {
        id
        name
        faction { id name }
        server { id name slug region { slug } }
      }
    }
  }
}`,
      variables: all.variables,
      cacheTier: "dynamic",
      useUserAuth: input.use_user_auth,
      onlySpendUserPoints: input.only_spend_user_points,
      extractPath: ["guildData", "guilds"],
    };
  }

  const idSpecs: Array<[string, string, unknown]> =
    input.id !== undefined
      ? [["id", "Int", input.id]]
      : [
          ["name", "String", input.name],
          ["serverSlug", "String", input.server_slug],
          ["serverRegion", "String", input.server_region],
        ];
  const gv = buildVarDecls(idSpecs);

  let sectionSelection = `
    id
    name
    description
    type
    competitionMode
    stealthMode
    faction { id name }
    server { id name slug normalizedName region { id slug name } }
    tags { id name }
    teams { id name }
  `;
  const extraSpecs: Array<[string, string, unknown]> = [];

  switch (input.section) {
    case "profile":
      break;
    case "members": {
      const specs: Array<[string, string, unknown]> = [
        ["limit", "Int", input.limit],
        ["page", "Int", input.page],
      ];
      const fv = buildVarDecls(specs);
      extraSpecs.push(...specs);
      sectionSelection = `id name members${fv.args} { total per_page current_page has_more_pages data { id canonicalID name classID level guildRank } }`;
      break;
    }
    case "attendance": {
      const specs: Array<[string, string, unknown]> = [
        ["guildTagID", "Int", input.guild_tag_id],
        ["zoneID", "Int", input.zone_id],
        ["limit", "Int", input.limit],
        ["page", "Int", input.page],
      ];
      const fv = buildVarDecls(specs);
      extraSpecs.push(...specs);
      sectionSelection = `id name attendance${fv.args} { total per_page current_page has_more_pages data { code startTime zone { id name } players { name type presence } } }`;
      break;
    }
    case "tags":
      sectionSelection = `id name tags { id name }`;
      break;
    case "zone_ranking": {
      const zv = buildVarDecls([["zoneId", "Int", input.zone_id]]);
      const pv = buildVarDecls([["size", "Int", input.size]]);
      const sv = buildVarDecls([
        ["size", "Int", input.size],
        ["difficulty", "Int", input.difficulty],
      ]);
      extraSpecs.push(
        ["zoneId", "Int", input.zone_id],
        ["size", "Int", input.size],
        ["difficulty", "Int", input.difficulty],
      );
      sectionSelection = `id name zoneRanking${zv.args} { progress${pv.args} { worldRank { number color } regionRank { number color } serverRank { number color } } speed${sv.args} { worldRank { number color } regionRank { number color } serverRank { number color } } completeRaidSpeed${sv.args} { worldRank { number color } regionRank { number color } serverRank { number color } } }`;
      break;
    }
  }

  const all = buildVarDecls([...idSpecs, ...extraSpecs]);
  return {
    tool: "wclf_guild",
    query: `query Guild_${input.section}${all.decls}${directive(input.only_spend_user_points)} {
  guildData {
    guild${gv.args} {
      ${sectionSelection}
    }
  }
}`,
    variables: all.variables,
    cacheTier: "dynamic",
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["guildData", "guild"],
  };
}

export function buildWorldRequest(input: z.infer<typeof WorldInputSchema>): GraphQLRequest {
  const opDir = directive(input.only_spend_user_points);
  const encId = input.encounter_id ?? input.id;

  switch (input.resource) {
    case "expansions":
      return {
        tool: "wclf_world",
        query: `query WorldExpansions${opDir} { worldData { expansions { id name zones { id name frozen } } } }`,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "expansions"],
      };
    case "regions":
      return {
        tool: "wclf_world",
        query: `query WorldRegions${opDir} { worldData { regions { id slug compactName name subregions { id name } } } }`,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "regions"],
      };
    case "subregion": {
      const all = buildVarDecls([["id", "Int!", input.id]]);
      return {
        tool: "wclf_world",
        query: `query WorldSubregion${all.decls}${opDir} { worldData { subregion(id: $id) { id name region { id slug name } servers(limit: 50, page: 1) { data { id name slug normalizedName } } } } }`,
        variables: all.variables,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "subregion"],
      };
    }
    case "servers": {
      const all = buildVarDecls([
        ["regionId", "Int!", input.region_id],
        ["limit", "Int", input.limit],
        ["page", "Int", input.page],
      ]);
      return {
        tool: "wclf_world",
        query: `query WorldServers${all.decls}${opDir} { worldData { region(id: $regionId) { id slug name servers(limit: $limit, page: $page) { total per_page current_page has_more_pages data { id name slug normalizedName blizzardID connectedRealmID seasonID } } } } }`,
        variables: all.variables,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "region"],
      };
    }
    case "server": {
      const all = buildVarDecls([
        ["id", "Int", input.id],
        ["region", "String", input.region],
        ["slug", "String", input.slug],
      ]);
      return {
        tool: "wclf_world",
        query: `query WorldServer${all.decls}${opDir} { worldData { server${all.args} { id name slug normalizedName blizzardID connectedRealmID seasonID region { id slug name } subregion { id name } } } }`,
        variables: all.variables,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "server"],
      };
    }
    case "zones": {
      const all = buildVarDecls([["expansion_id", "Int", input.expansion_id]]);
      return {
        tool: "wclf_world",
        query: `query WorldZones${all.decls}${opDir} { worldData { zones${all.args} { id name frozen expansion { id name } brackets { min max bucket type } difficulties { id name sizes } partitions { id name compactName default } encounters { id name journalID } } } }`,
        variables: all.variables,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "zones"],
      };
    }
    case "zone": {
      const all = buildVarDecls([["id", "Int!", input.id]]);
      return {
        tool: "wclf_world",
        query: `query WorldZone${all.decls}${opDir} { worldData { zone(id: $id) { id name frozen expansion { id name } brackets { min max bucket type } difficulties { id name sizes } partitions { id name compactName default } encounters { id name journalID } } } }`,
        variables: all.variables,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "zone"],
      };
    }
    case "encounter": {
      const all = buildVarDecls([["id", "Int!", encId]]);
      return {
        tool: "wclf_world",
        query: `query WorldEncounter${all.decls}${opDir} { worldData { encounter(id: $id) { id name journalID zone { id name } } } }`,
        variables: all.variables,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "encounter"],
      };
    }
    case "character_rankings": {
      const specs: Array<[string, string, unknown]> = [
        ["bracket", "Int", input.bracket],
        ["difficulty", "Int", input.difficulty],
        ["filter", "String", input.filter],
        ["page", "Int", input.page],
        ["partition", "Int", input.partition],
        ["serverRegion", "String", input.server_region],
        ["serverSlug", "String", input.server_slug],
        ["size", "Int", input.size],
        ["leaderboard", "LeaderboardRank", input.leaderboard],
        ["hardModeLevel", "HardModeLevelRankFilter", input.hard_mode_level],
        ["metric", "CharacterRankingMetricType", input.metric],
        ["includeCombatantInfo", "Boolean", input.include_combatant_info],
        ["includeOtherPlayers", "Boolean", input.include_other_players],
        ["className", "String", input.class_name],
        ["specName", "String", input.spec_name],
        ["externalBuffs", "ExternalBuffRankFilter", input.external_buffs],
      ];
      const fv = buildVarDecls(specs);
      const all = buildVarDecls([["id", "Int!", encId], ...specs]);
      return {
        tool: "wclf_world",
        query: `query EncounterCharRankings${all.decls}${opDir} { worldData { encounter(id: $id) { id name characterRankings${fv.args} } } }`,
        variables: all.variables,
        cacheTier: "dynamic",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "encounter"],
      };
    }
    case "fight_rankings": {
      const specs: Array<[string, string, unknown]> = [
        ["bracket", "Int", input.bracket],
        ["difficulty", "Int", input.difficulty],
        ["filter", "String", input.filter],
        ["page", "Int", input.page],
        ["partition", "Int", input.partition],
        ["serverRegion", "String", input.server_region],
        ["serverSlug", "String", input.server_slug],
        ["size", "Int", input.size],
        ["leaderboard", "LeaderboardRank", input.leaderboard],
        ["hardModeLevel", "HardModeLevelRankFilter", input.hard_mode_level],
        ["metric", "FightRankingMetricType", input.metric],
        ["includeOtherPlayers", "Boolean", input.include_other_players],
      ];
      const fv = buildVarDecls(specs);
      const all = buildVarDecls([["id", "Int!", encId], ...specs]);
      return {
        tool: "wclf_world",
        query: `query EncounterFightRankings${all.decls}${opDir} { worldData { encounter(id: $id) { id name fightRankings${fv.args} } } }`,
        variables: all.variables,
        cacheTier: "dynamic",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["worldData", "encounter"],
      };
    }
  }
}

const GAMEDATA_META = {
  abilities: { single: "ability", list: "abilities", fields: "id name icon" },
  items: { single: "item", list: "items", fields: "id name icon" },
  item_sets: { single: "item_set", list: "item_sets", fields: "id name" },
  enchants: { single: "enchant", list: "enchants", fields: "id name" },
  achievements: { single: "achievement", list: "achievements", fields: "id name icon" },
  maps: { single: "map", list: "maps", fields: "id name" },
  npcs: { single: "npc", list: "npcs", fields: "id name" },
  zones: { single: "zone", list: "zones", fields: "id name" },
} as const;

export function buildGameDataRequest(input: z.infer<typeof GameDataInputSchema>): GraphQLRequest {
  const opDir = directive(input.only_spend_user_points);

  if (input.resource === "classes") {
    if (input.id !== undefined) {
      const all = buildVarDecls([
        ["id", "Int!", input.id],
        ["faction_id", "Int", input.faction_id],
        ["zone_id", "Int", input.zone_id],
      ]);
      return {
        tool: "wclf_gamedata",
        query: `query GameClass${all.decls}${opDir} { gameData { class${all.args} { id name slug specs { id name slug } } } }`,
        variables: all.variables,
        cacheTier: "static",
        useUserAuth: input.use_user_auth,
        onlySpendUserPoints: input.only_spend_user_points,
        extractPath: ["gameData", "class"],
      };
    }
    const all = buildVarDecls([
      ["faction_id", "Int", input.faction_id],
      ["zone_id", "Int", input.zone_id],
    ]);
    return {
      tool: "wclf_gamedata",
      query: `query GameClasses${all.decls}${opDir} { gameData { classes${all.args} { id name slug specs { id name slug } } } }`,
      variables: all.variables,
      cacheTier: "static",
      useUserAuth: input.use_user_auth,
      onlySpendUserPoints: input.only_spend_user_points,
      extractPath: ["gameData", "classes"],
    };
  }

  if (input.resource === "factions") {
    return {
      tool: "wclf_gamedata",
      query: `query GameFactions${opDir} { gameData { factions { id name } } }`,
      cacheTier: "static",
      useUserAuth: input.use_user_auth,
      onlySpendUserPoints: input.only_spend_user_points,
      extractPath: ["gameData", "factions"],
    };
  }

  const meta = GAMEDATA_META[input.resource];
  if (input.id !== undefined) {
    const all = buildVarDecls([["id", "Int!", input.id]]);
    return {
      tool: "wclf_gamedata",
      query: `query GameData_${meta.single}${all.decls}${opDir} { gameData { ${meta.single}(id: $id) { ${meta.fields} } } }`,
      variables: all.variables,
      cacheTier: "static",
      useUserAuth: input.use_user_auth,
      onlySpendUserPoints: input.only_spend_user_points,
      extractPath: ["gameData", meta.single],
    };
  }

  const all = buildVarDecls([
    ["limit", "Int", input.limit],
    ["page", "Int", input.page],
  ]);
  return {
    tool: "wclf_gamedata",
    query: `query GameData_${meta.list}${all.decls}${opDir} { gameData { ${meta.list}${all.args} { total per_page current_page has_more_pages data { ${meta.fields} } } } }`,
    variables: all.variables,
    cacheTier: "static",
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["gameData", meta.list],
  };
}

export function buildUserRequest(input: z.infer<typeof UserInputSchema>): GraphQLRequest {
  const opDir = directive(input.only_spend_user_points);
  if (input.section === "current") {
    return {
      tool: "wclf_user",
      query: `query CurrentUser${opDir} { userData { currentUser { id name avatar battleTag guilds { id name server { slug region { slug } } } characters { id name server { slug region { slug } } } } } }`,
      cacheTier: "none",
      useUserAuth: true,
      onlySpendUserPoints: input.only_spend_user_points,
      extractPath: ["userData", "currentUser"],
    };
  }
  const all = buildVarDecls([["id", "Int!", input.id]]);
  return {
    tool: "wclf_user",
    query: `query UserById${all.decls}${opDir} { userData { user(id: $id) { id name avatar guilds { id name server { slug region { slug } } } characters { id name server { slug region { slug } } } } } }`,
    variables: all.variables,
    cacheTier: "none",
    useUserAuth: input.use_user_auth,
    onlySpendUserPoints: input.only_spend_user_points,
    extractPath: ["userData", "user"],
  };
}

export const RATE_LIMIT_QUERY = `query RateLimitStatus {
  rateLimitData {
    limitPerHour
    pointsSpentThisHour
    pointsResetIn
    databaseLimitPerHour
    databasePointsSpentThisHour
    userHasRemainingPoints
    userPointsResetIn
  }
}`;
