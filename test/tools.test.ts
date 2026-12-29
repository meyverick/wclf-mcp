import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FOREVER_HOST } from "../src/config.ts";
import { TOOL_DESCRIPTIONS } from "../src/descriptions.ts";
import {
  buildCharacterRequest,
  buildGameDataRequest,
  buildGuildRequest,
  buildReportEventsRequest,
  buildReportGraphRequest,
  buildReportRankingsRequest,
  buildReportRequest,
  buildReportsRequest,
  buildReportTableRequest,
  buildUserRequest,
  buildWorldRequest,
} from "../src/queries.ts";
import { inspectSchema } from "../src/schema-tool.ts";
import {
  CHARACTER_SECTIONS,
  CharacterInputSchema,
  GAMEDATA_RESOURCES,
  GameDataInputSchema,
  GUILD_SECTIONS,
  GuildInputSchema,
  REPORT_SECTIONS,
  ReportEventsInputSchema,
  ReportGraphInputSchema,
  ReportInputSchema,
  ReportRankingsInputSchema,
  ReportsInputSchema,
  ReportTableInputSchema,
  USER_SECTIONS,
  UserInputSchema,
  WORLD_RESOURCES,
  WorldInputSchema,
} from "../src/schemas.ts";
import {
  createServer,
  LOGIN_ANNOTATIONS,
  READ_ONLY_ANNOTATIONS,
  TOOL_NAMES,
} from "../src/server.ts";
import { Upstream } from "../src/upstream.ts";

describe("Schema validation and tool builders", () => {
  test("all 15 tool descriptions exist and document every selector value", () => {
    expect(TOOL_NAMES).toHaveLength(15);
    for (const name of TOOL_NAMES) {
      expect(TOOL_DESCRIPTIONS[name]).toBeDefined();
      expect((TOOL_DESCRIPTIONS[name] ?? "").length).toBeGreaterThan(20);
    }
    for (const s of REPORT_SECTIONS) expect(TOOL_DESCRIPTIONS.wclf_report).toContain(s);
    for (const s of CHARACTER_SECTIONS) expect(TOOL_DESCRIPTIONS.wclf_character).toContain(s);
    for (const s of GUILD_SECTIONS) expect(TOOL_DESCRIPTIONS.wclf_guild).toContain(s);
    for (const r of WORLD_RESOURCES) expect(TOOL_DESCRIPTIONS.wclf_world).toContain(r);
    for (const r of GAMEDATA_RESOURCES) expect(TOOL_DESCRIPTIONS.wclf_gamedata).toContain(r);
    for (const s of USER_SECTIONS) expect(TOOL_DESCRIPTIONS.wclf_user).toContain(s);
    expect(READ_ONLY_ANNOTATIONS.readOnlyHint).toBe(true);
    expect(READ_ONLY_ANNOTATIONS.destructiveHint).toBe(false);
    expect(READ_ONLY_ANNOTATIONS.idempotentHint).toBe(true);
    expect(READ_ONLY_ANNOTATIONS.openWorldHint).toBe(true);
    expect(LOGIN_ANNOTATIONS.readOnlyHint).toBe(false);
    expect(LOGIN_ANNOTATIONS.destructiveHint).toBe(false);
    expect(LOGIN_ANNOTATIONS.idempotentHint).toBe(false);
    expect(LOGIN_ANNOTATIONS.openWorldHint).toBe(true);
    expect(TOOL_DESCRIPTIONS.wclf_login).toContain("browser");
    expect(TOOL_DESCRIPTIONS.wclf_login).toContain("pending");
    expect(TOOL_DESCRIPTIONS.wclf_login).toContain("sign in and authorize");
    expect(TOOL_DESCRIPTIONS.wclf_login).toContain(
      "wait for their answer before calling wclf_login again",
    );
    expect(TOOL_DESCRIPTIONS.wclf_login).toContain("each later call opens a new tab");
    expect(TOOL_DESCRIPTIONS.wclf_login).toContain("home page after signing in is expected");
    expect(TOOL_DESCRIPTIONS.wclf_login).toContain("calling wclf_login again then finishes");
    expect(TOOL_DESCRIPTIONS.wclf_report).toContain("wclf_login");
    expect(TOOL_DESCRIPTIONS.wclf_user).toContain("wclf_login");
  });

  test("wclf_reports enforces scoping filter and complete guild server info", () => {
    expect(ReportsInputSchema.safeParse({}).success).toBe(false);
    expect(ReportsInputSchema.safeParse({ guild_name: "Example" }).success).toBe(false);
    const valid = ReportsInputSchema.parse({
      guild_name: "Example",
      guild_server_slug: "pvp",
      guild_server_region: "EU",
    });
    expect(valid.limit).toBe(10);
    const req = buildReportsRequest(valid);
    expect(req.query).toContain("reportData");
    expect(req.variables?.guildServerSlug).toBe("pvp");
  });

  test("report combat tools enforce defaults and bind GraphQL variables", () => {
    const r = buildReportRequest(ReportInputSchema.parse({ code: "ABC", section: "fights" }));
    expect(r.reportCode).toBe("ABC");
    expect(r.query).toContain("inProgress");

    const t = buildReportTableRequest(
      ReportTableInputSchema.parse({ code: "ABC", data_type: "DamageDone", fight_ids: [3] }),
    );
    expect(t.variables?.dataType).toBe("DamageDone");
    expect(t.variables?.fightIDs).toEqual([3]);

    const e = buildReportEventsRequest(
      ReportEventsInputSchema.parse({ code: "ABC", data_type: "Deaths" }),
    );
    expect(e.variables?.limit).toBe(200);
    expect(e.query).toContain("nextPageTimestamp");

    const g = buildReportGraphRequest(
      ReportGraphInputSchema.parse({ code: "ABC", data_type: "Healing" }),
    );
    expect(g.variables?.dataType).toBe("Healing");

    const rk = buildReportRankingsRequest(
      ReportRankingsInputSchema.parse({ code: "ABC", fight_ids: [3], player_metric: "dps" }),
    );
    expect(rk.variables?.playerMetric).toBe("dps");
  });

  test("character and guild validate identity rules and encounter_id requirement", () => {
    expect(CharacterInputSchema.safeParse({}).success).toBe(false);
    expect(CharacterInputSchema.safeParse({ id: 1, section: "encounter_rankings" }).success).toBe(
      false,
    );
    const ch = CharacterInputSchema.parse({
      name: "Thrall",
      server_slug: "pvp",
      server_region: "EU",
      section: "zone_rankings",
    });
    expect(buildCharacterRequest(ch).query).toContain("zoneRankings");

    expect(GuildInputSchema.safeParse({}).success).toBe(false);
    const gl = GuildInputSchema.parse({ section: "list", server_slug: "pvp", server_region: "EU" });
    expect(buildGuildRequest(gl).query).toContain("guilds");

    const ga = GuildInputSchema.parse({ id: 42, section: "attendance", limit: 10, page: 2 });
    expect(buildGuildRequest(ga).query).toContain("attendance");
  });

  test("world, gamedata, and user builders produce expected cache tiers", () => {
    expect(buildWorldRequest(WorldInputSchema.parse({ resource: "zones" })).cacheTier).toBe(
      "static",
    );
    expect(
      buildWorldRequest(
        WorldInputSchema.parse({ resource: "character_rankings", encounter_id: 100 }),
      ).cacheTier,
    ).toBe("dynamic");
    expect(
      buildGameDataRequest(GameDataInputSchema.parse({ resource: "abilities", id: 133 })).query,
    ).toContain("ability(id: $id)");
    expect(
      buildGameDataRequest(GameDataInputSchema.parse({ resource: "abilities" })).variables?.limit,
    ).toBe(50);
    expect(buildUserRequest(UserInputSchema.parse({ section: "current" })).cacheTier).toBe("none");
    expect(UserInputSchema.safeParse({ section: "by_id" }).success).toBe(false);
  });

  test("inspectSchema caches introspection and supports root, type_name, and search modes", async () => {
    let calls = 0;
    const upstream = new Upstream({
      config: {
        clientId: "cid",
        clientSecret: "csecret",
        userToken: undefined,
        baseUrl: FOREVER_HOST,
        oauthUrl: `${FOREVER_HOST}/oauth/token`,
      },
      log: () => {},
      fetchImpl: async (input) => {
        const url = input.toString();
        if (url.endsWith("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
            status: 200,
          });
        }
        calls += 1;
        return new Response(
          JSON.stringify({
            data: {
              __schema: {
                queryType: { name: "Query" },
                types: [
                  {
                    kind: "OBJECT",
                    name: "Query",
                    fields: [
                      {
                        name: "reportData",
                        description: "Reports root",
                        args: [],
                        type: { kind: "OBJECT", name: "ReportData" },
                      },
                    ],
                  },
                  {
                    kind: "ENUM",
                    name: "TableDataType",
                    description: "Table types",
                    enumValues: [{ name: "Summary" }, { name: "DamageDone" }],
                  },
                  {
                    kind: "OBJECT",
                    name: "Guild",
                    fields: [
                      {
                        name: "attendance",
                        description: "Attendance data",
                        args: [{ name: "limit", type: { kind: "SCALAR", name: "Int" } }],
                        type: { kind: "OBJECT", name: "GuildAttendancePagination" },
                      },
                    ],
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      },
    });

    const root = (await inspectSchema(upstream, {})) as { root_fields: Array<{ name: string }> };
    expect(root.root_fields[0]?.name).toBe("reportData");

    const en = (await inspectSchema(upstream, { type_name: "TableDataType" })) as {
      enum_values: string[];
    };
    expect(en.enum_values).toEqual(["Summary", "DamageDone"]);

    const search = (await inspectSchema(upstream, { search: "attendance" })) as {
      count: number;
    };
    expect(search.count).toBeGreaterThanOrEqual(1);
    expect(calls).toBe(1); // Cached for session!
  });

  test("character encounter_rankings and world rankings validate matching metric enums", () => {
    expect(
      CharacterInputSchema.safeParse({
        id: 1,
        section: "encounter_rankings",
        encounter_id: 100,
        metric: "points_and_damage",
      }).success,
    ).toBe(false);
    expect(
      CharacterInputSchema.safeParse({
        id: 1,
        section: "encounter_rankings",
        encounter_id: 100,
        metric: "dps",
      }).success,
    ).toBe(true);
    expect(
      WorldInputSchema.safeParse({
        resource: "character_rankings",
        encounter_id: 100,
        metric: "invalid_metric",
      }).success,
    ).toBe(false);
    expect(
      WorldInputSchema.safeParse({
        resource: "fight_rankings",
        encounter_id: 100,
        metric: "speed",
      }).success,
    ).toBe(true);
  });

  test("curated query builder attaches @onlySpendUserPoints when requested", () => {
    const req = buildReportTableRequest(
      ReportTableInputSchema.parse({
        code: "ABC",
        data_type: "DamageDone",
        only_spend_user_points: true,
      }),
    );
    expect(req.query).toContain("@onlySpendUserPoints");
    expect(req.onlySpendUserPoints).toBe(true);
  });

  test("createServer handles wclf_status validation, live refresh, wclf_user missing token, and uncached wclf_graphql", async () => {
    let gqlCalls = 0;
    const upstream = new Upstream({
      config: {
        clientId: "cid",
        clientSecret: "csecret",
        userToken: undefined,
        baseUrl: FOREVER_HOST,
        oauthUrl: `${FOREVER_HOST}/oauth/token`,
      },
      log: () => {},
      fetchImpl: async (input) => {
        const url = input.toString();
        if (url.endsWith("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
            status: 200,
          });
        }
        gqlCalls += 1;
        return new Response(
          JSON.stringify({
            data: {
              rateLimitData: {
                limitPerHour: 1000,
                pointsSpentThisHour: gqlCalls,
                pointsResetIn: 3500,
                databaseLimitPerHour: 250,
                databasePointsSpentThisHour: 0,
                userHasRemainingPoints: null,
                userPointsResetIn: null,
              },
            },
          }),
          { status: 200 },
        );
      },
    });

    const server = createServer(upstream);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // Local status makes 0 calls
      const s0 = await client.callTool({ name: "wclf_status", arguments: {} });
      expect(gqlCalls).toBe(0);
      expect(s0.isError).toBeFalsy();

      // Invalid status arg is rejected by MCP SDK schema validation before reaching upstream
      const sBad = await client.callTool({ name: "wclf_status", arguments: { live: "yes" } });
      expect(sBad.isError).toBe(true);
      const sBadText = (sBad.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(sBadText).toContain("Invalid arguments");
      expect(gqlCalls).toBe(0);

      // Live status hits upstream
      const sLive = await client.callTool({ name: "wclf_status", arguments: { live: true } });
      expect(gqlCalls).toBe(1);
      const sLiveText = (sLive.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(JSON.parse(sLiveText).rate_limit.limitPerHour).toBe(1000);

      // wclf_user current without token returns user_token_missing with 0 extra fetches
      const uRes = await client.callTool({ name: "wclf_user", arguments: { section: "current" } });
      expect(uRes.isError).toBe(true);
      const uText = (uRes.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(JSON.parse(uText).error.code).toBe("user_token_missing");
      expect(JSON.parse(uText).error.message).toContain("wclf_login");
      expect(JSON.parse(uText).error.message).toContain("WCL_USER_TOKEN");
      expect(JSON.parse(uText).error.hint).toContain("wclf_login");
      expect(gqlCalls).toBe(1);

      // wclf_graphql touching rateLimitData bypasses cache every time
      await client.callTool({
        name: "wclf_graphql",
        arguments: { query: "{ rateLimitData { limitPerHour } }" },
      });
      await client.callTool({
        name: "wclf_graphql",
        arguments: { query: "{ rateLimitData { limitPerHour } }" },
      });
      expect(gqlCalls).toBe(3);

      // wclf_graphql mutation is blocked locally with validation error
      const mRes = await client.callTool({
        name: "wclf_graphql",
        arguments: { query: "mutation { doBadThing }" },
      });
      expect(mRes.isError).toBe(true);
      const mText = (mRes.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(JSON.parse(mText).error.code).toBe("validation");
      expect(gqlCalls).toBe(3);

      // After a runtime token swap the server reads the token through Upstream:
      // status flips to configured and wclf_user current passes the local gate
      // (the fixture handler returns no currentUser node, hence not_found).
      upstream.setUserToken("LOGIN_SERVER_TOKEN");
      const sAfter = await client.callTool({ name: "wclf_status", arguments: {} });
      const sAfterText = (sAfter.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(JSON.parse(sAfterText).user_token_configured).toBe(true);
      const uAfter = await client.callTool({
        name: "wclf_user",
        arguments: { section: "current" },
      });
      expect(uAfter.isError).toBe(true);
      const uAfterText = (uAfter.content as Array<{ text: string }>)[0]?.text ?? "";
      expect(JSON.parse(uAfterText).error.code).toBe("not_found");
      expect(gqlCalls).toBe(4);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
