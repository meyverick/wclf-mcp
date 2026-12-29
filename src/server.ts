import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TOOL_DESCRIPTIONS } from "./descriptions.ts";
import { jsonError, jsonOk, WclfError } from "./errors.ts";
import { guardReadOnlyGraphQL } from "./graphql-guard.ts";
import { USER_TOKEN_MISSING_HINT } from "./hints.ts";
import { LoginManager } from "./login.ts";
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
  RATE_LIMIT_QUERY,
} from "./queries.ts";
import { inspectSchema } from "./schema-tool.ts";
import {
  CharacterInputSchema,
  GameDataInputSchema,
  GraphQLInputSchema,
  GuildInputSchema,
  LoginInputSchema,
  ReportEventsInputSchema,
  ReportGraphInputSchema,
  ReportInputSchema,
  ReportRankingsInputSchema,
  ReportsInputSchema,
  ReportTableInputSchema,
  SchemaInputSchema,
  StatusInputSchema,
  UserInputSchema,
  WorldInputSchema,
} from "./schemas.ts";
import type { Upstream } from "./upstream.ts";
import { SERVER_NAME, VERSION } from "./version.ts";

export const TOOL_NAMES = [
  "wclf_status",
  "wclf_login",
  "wclf_reports",
  "wclf_report",
  "wclf_report_table",
  "wclf_report_events",
  "wclf_report_graph",
  "wclf_report_rankings",
  "wclf_character",
  "wclf_guild",
  "wclf_world",
  "wclf_gamedata",
  "wclf_user",
  "wclf_schema",
  "wclf_graphql",
] as const;

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** wclf_login opens the user's browser, so it is not read-only: clients may ask before running it. */
export const LOGIN_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

function wrap(upstream: Upstream, fn: () => Promise<unknown>) {
  return async () => {
    try {
      const result = await fn();
      return jsonOk(result);
    } catch (err) {
      return jsonError(err, upstream.secrets);
    }
  };
}

export function createServer(
  upstream: Upstream,
  loginManager: LoginManager = new LoginManager({
    config: upstream.config,
    onToken: upstream,
  }),
): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: VERSION,
  });

  server.registerTool(
    "wclf_status",
    {
      description: TOOL_DESCRIPTIONS.wclf_status,
      inputSchema: StatusInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = StatusInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        if (checked.data.live) {
          await upstream.execute({
            tool: "wclf_status",
            query: RATE_LIMIT_QUERY,
            cacheTier: "none",
          });
        }
        return {
          version: VERSION,
          host: upstream.config.baseUrl,
          endpoint: upstream.effectiveEndpointPath,
          credentials_configured: Boolean(upstream.config.clientId && upstream.config.clientSecret),
          user_token_configured: Boolean(upstream.userToken),
          user_token_source: upstream.userTokenSource,
          user_token_expires_at: upstream.userTokenExpiresAt,
          login_pending: loginManager.pending,
          rate_limit: upstream.lastRateLimit,
          cache: upstream.cacheStats,
        };
      })(),
  );

  server.registerTool(
    "wclf_login",
    {
      description: TOOL_DESCRIPTIONS.wclf_login,
      inputSchema: LoginInputSchema.shape,
      annotations: LOGIN_ANNOTATIONS,
    },
    (args, extra) =>
      wrap(upstream, async () => {
        const checked = LoginInputSchema.safeParse(args ?? {});
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return loginManager.login({ signal: extra.signal });
      })(),
  );

  server.registerTool(
    "wclf_reports",
    {
      description: TOOL_DESCRIPTIONS.wclf_reports,
      inputSchema: ReportsInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = ReportsInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildReportsRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_report",
    {
      description: TOOL_DESCRIPTIONS.wclf_report,
      inputSchema: ReportInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = ReportInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildReportRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_report_table",
    {
      description: TOOL_DESCRIPTIONS.wclf_report_table,
      inputSchema: ReportTableInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = ReportTableInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildReportTableRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_report_events",
    {
      description: TOOL_DESCRIPTIONS.wclf_report_events,
      inputSchema: ReportEventsInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = ReportEventsInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildReportEventsRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_report_graph",
    {
      description: TOOL_DESCRIPTIONS.wclf_report_graph,
      inputSchema: ReportGraphInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = ReportGraphInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildReportGraphRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_report_rankings",
    {
      description: TOOL_DESCRIPTIONS.wclf_report_rankings,
      inputSchema: ReportRankingsInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = ReportRankingsInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildReportRankingsRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_character",
    {
      description: TOOL_DESCRIPTIONS.wclf_character,
      inputSchema: CharacterInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = CharacterInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildCharacterRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_guild",
    {
      description: TOOL_DESCRIPTIONS.wclf_guild,
      inputSchema: GuildInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = GuildInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildGuildRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_world",
    {
      description: TOOL_DESCRIPTIONS.wclf_world,
      inputSchema: WorldInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = WorldInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildWorldRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_gamedata",
    {
      description: TOOL_DESCRIPTIONS.wclf_gamedata,
      inputSchema: GameDataInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = GameDataInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return upstream.execute(buildGameDataRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_user",
    {
      description: TOOL_DESCRIPTIONS.wclf_user,
      inputSchema: UserInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = UserInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        if (checked.data.section === "current" && !upstream.userToken) {
          throw new WclfError({
            code: "user_token_missing",
            message:
              "No active user token to query userData.currentUser. Run wclf_login or set WCL_USER_TOKEN (or pass --user-token).",
            hint: USER_TOKEN_MISSING_HINT,
          });
        }
        return upstream.execute(buildUserRequest(checked.data));
      })(),
  );

  server.registerTool(
    "wclf_schema",
    {
      description: TOOL_DESCRIPTIONS.wclf_schema,
      inputSchema: SchemaInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = SchemaInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        return inspectSchema(upstream, checked.data);
      })(),
  );

  server.registerTool(
    "wclf_graphql",
    {
      description: TOOL_DESCRIPTIONS.wclf_graphql,
      inputSchema: GraphQLInputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      wrap(upstream, async () => {
        const checked = GraphQLInputSchema.safeParse(args);
        if (!checked.success) {
          throw new WclfError({
            code: "validation",
            message: checked.error.issues.map((i) => i.message).join("; "),
          });
        }
        const guarded = guardReadOnlyGraphQL(checked.data.query, {
          operationName: checked.data.operation_name,
          onlySpendUserPoints: checked.data.only_spend_user_points,
        });
        return upstream.execute({
          tool: "wclf_graphql",
          query: guarded.query,
          variables: checked.data.variables,
          operationName: guarded.operationName,
          cacheTier: guarded.usesUncachedRoot ? "none" : "dynamic",
          useUserAuth: checked.data.use_user_auth,
          onlySpendUserPoints: checked.data.only_spend_user_points,
          rawEnvelope: true,
        });
      })(),
  );

  return server;
}
