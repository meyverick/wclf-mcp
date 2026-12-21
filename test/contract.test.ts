import { describe, expect, test } from "bun:test";
import {
  CHARACTER_PAGE_RANKING_METRICS,
  CHARACTER_RANKING_METRICS,
  EVENT_DATA_TYPES,
  EXTERNAL_BUFF_FILTERS,
  FIGHT_RANKING_METRICS,
  GRAPH_DATA_TYPES,
  HARD_MODE_FILTERS,
  HOSTILITY_TYPES,
  KILL_TYPES,
  LEADERBOARD_RANKS,
  RANKING_COMPARE_TYPES,
  RANKING_TIMEFRAME_TYPES,
  REPORT_RANKING_METRICS,
  ROLE_TYPES,
  TABLE_DATA_TYPES,
  VIEW_TYPES,
} from "../src/schemas.ts";
import fixture from "./fixtures/forever-schema.json" with { type: "json" };

interface FixtureType {
  kind: string;
  name: string;
  fields?: string[];
  enumValues?: string[];
}

const typeMap = new Map((fixture.types as FixtureType[]).map((t) => [t.name, t]));

describe("Forever GraphQL schema contract", () => {
  const enumChecks: Array<[string, readonly string[]]> = [
    ["TableDataType", TABLE_DATA_TYPES],
    ["EventDataType", EVENT_DATA_TYPES],
    ["GraphDataType", GRAPH_DATA_TYPES],
    ["ViewType", VIEW_TYPES],
    ["HostilityType", HOSTILITY_TYPES],
    ["KillType", KILL_TYPES],
    ["RankingCompareType", RANKING_COMPARE_TYPES],
    ["RankingTimeframeType", RANKING_TIMEFRAME_TYPES],
    ["RoleType", ROLE_TYPES],
    ["LeaderboardRank", LEADERBOARD_RANKS],
    ["ExternalBuffRankFilter", EXTERNAL_BUFF_FILTERS],
    ["HardModeLevelRankFilter", HARD_MODE_FILTERS],
    ["ReportRankingMetricType", REPORT_RANKING_METRICS],
    ["CharacterRankingMetricType", CHARACTER_RANKING_METRICS],
    ["CharacterPageRankingMetricType", CHARACTER_PAGE_RANKING_METRICS],
    ["FightRankingMetricType", FIGHT_RANKING_METRICS],
  ];

  for (const [typeName, localValues] of enumChecks) {
    test(`enum ${typeName} matches introspected Forever schema`, () => {
      const schemaType = typeMap.get(typeName);
      expect(schemaType).toBeDefined();
      expect(schemaType?.kind).toBe("ENUM");
      expect([...localValues].sort()).toEqual([...(schemaType?.enumValues ?? [])].sort());
    });
  }

  test("root Query fields referenced by curated tools exist in Forever schema", () => {
    const queryType = typeMap.get("Query");
    expect(queryType).toBeDefined();
    const fields = new Set(queryType?.fields ?? []);
    for (const rootField of [
      "reportData",
      "characterData",
      "guildData",
      "worldData",
      "gameData",
      "userData",
      "rateLimitData",
    ]) {
      expect(fields.has(rootField)).toBe(true);
    }
  });

  test("child fields queried by curated builders exist on their Forever schema types", () => {
    const childChecks: Array<[string, string[]]> = [
      ["ReportData", ["report", "reports"]],
      [
        "Report",
        [
          "code",
          "title",
          "startTime",
          "endTime",
          "visibility",
          "revision",
          "segments",
          "exportedSegments",
          "fights",
          "masterData",
          "playerDetails",
          "phases",
          "archiveStatus",
          "rankedCharacters",
          "table",
          "events",
          "graph",
          "rankings",
        ],
      ],
      ["ReportEventPaginator", ["data", "nextPageTimestamp"]],
      ["CharacterData", ["character"]],
      [
        "Character",
        [
          "id",
          "canonicalID",
          "name",
          "classID",
          "level",
          "hidden",
          "guildRank",
          "faction",
          "server",
          "guilds",
          "encounterRankings",
          "zoneRankings",
          "recentReports",
          "gameData",
        ],
      ],
      ["GuildData", ["guild", "guilds"]],
      [
        "Guild",
        [
          "id",
          "name",
          "description",
          "type",
          "competitionMode",
          "stealthMode",
          "faction",
          "server",
          "tags",
          "teams",
          "members",
          "attendance",
          "zoneRanking",
        ],
      ],
      ["WorldData", ["expansions", "regions", "subregion", "server", "zones", "zone", "encounter"]],
      ["Encounter", ["id", "name", "journalID", "characterRankings", "fightRankings", "zone"]],
      [
        "GameData",
        [
          "classes",
          "class",
          "factions",
          "abilities",
          "ability",
          "items",
          "item",
          "item_sets",
          "item_set",
          "enchants",
          "enchant",
          "achievements",
          "achievement",
          "maps",
          "map",
          "npcs",
          "npc",
          "zones",
          "zone",
        ],
      ],
      ["UserData", ["currentUser", "user"]],
      [
        "RateLimitData",
        [
          "limitPerHour",
          "pointsSpentThisHour",
          "pointsResetIn",
          "databaseLimitPerHour",
          "databasePointsSpentThisHour",
          "userHasRemainingPoints",
          "userPointsResetIn",
        ],
      ],
    ];

    for (const [typeName, expectedFields] of childChecks) {
      const schemaType = typeMap.get(typeName);
      expect(schemaType).toBeDefined();
      const fieldSet = new Set(schemaType?.fields ?? []);
      for (const f of expectedFields) {
        expect(fieldSet.has(f)).toBe(true);
      }
    }
  });
});
