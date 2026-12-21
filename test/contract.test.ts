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
});
