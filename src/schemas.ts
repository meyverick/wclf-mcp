import { z } from "zod";

export const TABLE_DATA_TYPES = [
  "Summary",
  "Buffs",
  "Casts",
  "DamageDone",
  "DamageTaken",
  "Deaths",
  "Debuffs",
  "Dispels",
  "Healing",
  "Interrupts",
  "Resources",
  "Summons",
  "Survivability",
  "Threat",
] as const;

export const EVENT_DATA_TYPES = [
  "All",
  "Buffs",
  "Casts",
  "CombatantInfo",
  "DamageDone",
  "DamageTaken",
  "Deaths",
  "Debuffs",
  "Dispels",
  "Healing",
  "Interrupts",
  "Resources",
  "Summons",
  "Threat",
] as const;

export const GRAPH_DATA_TYPES = TABLE_DATA_TYPES;

export const VIEW_TYPES = ["Default", "Ability", "Source", "Target"] as const;
export const HOSTILITY_TYPES = ["Friendlies", "Enemies"] as const;
export const KILL_TYPES = ["All", "Encounters", "Kills", "Trash", "Wipes"] as const;
export const RANKING_COMPARE_TYPES = ["Rankings", "Parses"] as const;
export const RANKING_TIMEFRAME_TYPES = ["Today", "Historical"] as const;
export const ROLE_TYPES = ["Any", "DPS", "Healer", "Tank"] as const;
export const LEADERBOARD_RANKS = ["Any", "LogsOnly"] as const;
export const EXTERNAL_BUFF_FILTERS = ["Any", "Require", "Exclude"] as const;
export const HARD_MODE_FILTERS = [
  "Any",
  "Highest",
  "NormalMode",
  "Level0",
  "Level1",
  "Level2",
  "Level3",
  "Level4",
] as const;

export const REPORT_RANKING_METRICS = [
  "bosscdps",
  "bossdps",
  "bossndps",
  "bossrdps",
  "default",
  "dps",
  "hps",
  "krsi",
  "playerscore",
  "playerspeed",
  "cdps",
  "ndps",
  "rdps",
  "tankhps",
  "wdps",
] as const;

export const CHARACTER_RANKING_METRICS = [
  ...REPORT_RANKING_METRICS,
  "healercombineddps",
  "healercombinedbossdps",
  "healercombinedcdps",
  "healercombinedbosscdps",
  "healercombinedndps",
  "healercombinedbossndps",
  "healercombinedrdps",
  "healercombinedbossrdps",
  "tankcombineddps",
  "tankcombinedbossdps",
  "tankcombinedcdps",
  "tankcombinedbosscdps",
  "tankcombinedndps",
  "tankcombinedbossndps",
  "tankcombinedrdps",
  "tankcombinedbossrdps",
] as const;

export const CHARACTER_PAGE_RANKING_METRICS = [
  ...CHARACTER_RANKING_METRICS,
  "points_and_damage",
  "points_and_healing",
] as const;

export const FIGHT_RANKING_METRICS = [
  "default",
  "execution",
  "feats",
  "score",
  "speed",
  "progress",
] as const;

export const REPORT_SECTIONS = [
  "summary",
  "fights",
  "actors",
  "abilities",
  "player_details",
  "phases",
  "archive_status",
  "ranked_characters",
] as const;

export const CHARACTER_SECTIONS = [
  "profile",
  "encounter_rankings",
  "zone_rankings",
  "recent_reports",
  "game_data",
] as const;

export const GUILD_SECTIONS = [
  "profile",
  "members",
  "attendance",
  "tags",
  "zone_ranking",
  "list",
] as const;

export const WORLD_RESOURCES = [
  "expansions",
  "regions",
  "subregion",
  "servers",
  "server",
  "zones",
  "zone",
  "encounter",
  "character_rankings",
  "fight_rankings",
] as const;

export const GAMEDATA_RESOURCES = [
  "classes",
  "factions",
  "abilities",
  "items",
  "item_sets",
  "enchants",
  "achievements",
  "maps",
  "npcs",
  "zones",
] as const;

export const USER_SECTIONS = ["current", "by_id"] as const;

const authOptions = {
  use_user_auth: z.boolean().optional(),
  only_spend_user_points: z.boolean().optional(),
};

const commonReportFilters = {
  code: z.string().min(1),
  allow_unlisted: z.boolean().optional(),
  ability_id: z.number().optional(),
  death: z.number().int().optional(),
  difficulty: z.number().int().optional(),
  encounter_id: z.number().int().optional(),
  end_time: z.number().optional(),
  fight_ids: z.array(z.number().int()).optional(),
  filter_expression: z.string().optional(),
  hostility_type: z.enum(HOSTILITY_TYPES).optional(),
  kill_type: z.enum(KILL_TYPES).optional(),
  source_auras_absent: z.string().optional(),
  source_auras_present: z.string().optional(),
  source_class: z.string().optional(),
  source_id: z.number().int().optional(),
  source_instance_id: z.number().int().optional(),
  start_time: z.number().optional(),
  target_auras_absent: z.string().optional(),
  target_auras_present: z.string().optional(),
  target_class: z.string().optional(),
  target_id: z.number().int().optional(),
  target_instance_id: z.number().int().optional(),
  translate: z.boolean().optional(),
  view_options: z.number().int().optional(),
  wipe_cutoff: z.number().int().optional(),
  ...authOptions,
};

export const StatusInputSchema = z.object({
  live: z.boolean().default(false),
});

export const LoginInputSchema = z.object({});

export const ReportsInputSchema = z
  .object({
    guild_id: z.number().int().optional(),
    guild_name: z.string().min(1).optional(),
    guild_server_slug: z.string().min(1).optional(),
    guild_server_region: z.string().min(1).optional(),
    guild_tag_id: z.number().int().optional(),
    user_id: z.number().int().optional(),
    zone_id: z.number().int().optional(),
    game_zone_id: z.number().int().optional(),
    start_time: z.number().optional(),
    end_time: z.number().optional(),
    limit: z.number().int().min(1).max(100).default(10),
    page: z.number().int().min(1).default(1),
    ...authOptions,
  })
  .superRefine((val, ctx) => {
    const hasScope =
      val.guild_id !== undefined ||
      val.guild_name !== undefined ||
      val.user_id !== undefined ||
      val.zone_id !== undefined ||
      val.game_zone_id !== undefined;
    if (!hasScope) {
      ctx.addIssue({
        code: "custom",
        message:
          "Provide at least one scoping filter: guild_id, guild_name, user_id, zone_id, or game_zone_id.",
      });
    }
    if (val.guild_name !== undefined && (!val.guild_server_slug || !val.guild_server_region)) {
      ctx.addIssue({
        code: "custom",
        message:
          "guild_name requires both guild_server_slug (e.g. pvp, normal, roleplay, roleplay-pvp) and guild_server_region (US, EU, KR, TW, CN).",
      });
    }
  });

export const ReportInputSchema = z.object({
  code: z.string().min(1),
  allow_unlisted: z.boolean().optional(),
  section: z.enum(REPORT_SECTIONS).default("summary"),
  difficulty: z.number().int().optional(),
  encounter_id: z.number().int().optional(),
  fight_ids: z.array(z.number().int()).optional(),
  kill_type: z.enum(KILL_TYPES).optional(),
  start_time: z.number().optional(),
  end_time: z.number().optional(),
  include_combatant_info: z.boolean().optional(),
  translate: z.boolean().optional(),
  actor_type: z.string().optional(),
  actor_sub_type: z.string().optional(),
  ...authOptions,
});

export const ReportTableInputSchema = z.object({
  ...commonReportFilters,
  data_type: z.enum(TABLE_DATA_TYPES).default("Summary"),
  view_by: z.enum(VIEW_TYPES).optional(),
});

export const ReportEventsInputSchema = z.object({
  ...commonReportFilters,
  data_type: z.enum(EVENT_DATA_TYPES).default("All"),
  limit: z.number().int().min(1).max(10000).default(200),
  include_resources: z.boolean().optional(),
  use_ability_ids: z.boolean().optional(),
  use_actor_ids: z.boolean().optional(),
});

export const ReportGraphInputSchema = z.object({
  ...commonReportFilters,
  data_type: z.enum(GRAPH_DATA_TYPES).default("DamageDone"),
  view_by: z.enum(VIEW_TYPES).optional(),
});

export const ReportRankingsInputSchema = z.object({
  code: z.string().min(1),
  allow_unlisted: z.boolean().optional(),
  compare: z.enum(RANKING_COMPARE_TYPES).optional(),
  difficulty: z.number().int().optional(),
  encounter_id: z.number().int().optional(),
  fight_ids: z.array(z.number().int()).optional(),
  player_metric: z.enum(REPORT_RANKING_METRICS).optional(),
  timeframe: z.enum(RANKING_TIMEFRAME_TYPES).optional(),
  ...authOptions,
});

export const CharacterInputSchema = z
  .object({
    id: z.number().int().optional(),
    name: z.string().min(1).optional(),
    server_slug: z.string().min(1).optional(),
    server_region: z.string().min(1).optional(),
    section: z.enum(CHARACTER_SECTIONS).default("profile"),
    encounter_id: z.number().int().optional(),
    zone_id: z.number().int().optional(),
    metric: z.enum(CHARACTER_PAGE_RANKING_METRICS).optional(),
    difficulty: z.number().int().optional(),
    partition: z.number().int().optional(),
    size: z.number().int().optional(),
    role: z.enum(ROLE_TYPES).optional(),
    class_name: z.string().optional(),
    spec_name: z.string().optional(),
    by_bracket: z.boolean().optional(),
    compare: z.enum(RANKING_COMPARE_TYPES).optional(),
    timeframe: z.enum(RANKING_TIMEFRAME_TYPES).optional(),
    include_combatant_info: z.boolean().optional(),
    include_other_players: z.boolean().optional(),
    include_historical_graph: z.boolean().optional(),
    include_private_logs: z.boolean().optional(),
    spec_id: z.number().int().optional(),
    force_update: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).default(10),
    page: z.number().int().min(1).default(1),
    ...authOptions,
  })
  .superRefine((val, ctx) => {
    const hasTriple = Boolean(val.name) && Boolean(val.server_slug) && Boolean(val.server_region);
    if (val.id === undefined && !hasTriple) {
      ctx.addIssue({
        code: "custom",
        message:
          "Identify the character with either id or all three of (name, server_slug, server_region). Forever server_slug values are rulesets: pvp, normal, roleplay, roleplay-pvp.",
      });
    }
    if (val.section === "encounter_rankings" && val.encounter_id === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "section 'encounter_rankings' requires encounter_id.",
      });
    }
    if (
      val.section === "encounter_rankings" &&
      val.metric !== undefined &&
      !(CHARACTER_RANKING_METRICS as readonly string[]).includes(val.metric)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `metric '${val.metric}' is not valid for section 'encounter_rankings' (use CharacterRankingMetricType).`,
      });
    }
  });

export const GuildInputSchema = z
  .object({
    id: z.number().int().optional(),
    name: z.string().min(1).optional(),
    server_slug: z.string().min(1).optional(),
    server_region: z.string().min(1).optional(),
    server_id: z.number().int().optional(),
    section: z.enum(GUILD_SECTIONS).default("profile"),
    guild_tag_id: z.number().int().optional(),
    zone_id: z.number().int().optional(),
    size: z.number().int().optional(),
    difficulty: z.number().int().optional(),
    limit: z.number().int().min(1).max(100).default(25),
    page: z.number().int().min(1).default(1),
    ...authOptions,
  })
  .superRefine((val, ctx) => {
    if (val.section === "list") return;
    const hasTriple = Boolean(val.name) && Boolean(val.server_slug) && Boolean(val.server_region);
    if (val.id === undefined && !hasTriple) {
      ctx.addIssue({
        code: "custom",
        message:
          "Identify the guild with either id or all three of (name, server_slug, server_region), or use section 'list'. Forever server_slug values are rulesets: pvp, normal, roleplay, roleplay-pvp.",
      });
    }
  });

export const WorldInputSchema = z
  .object({
    resource: z.enum(WORLD_RESOURCES).default("zones"),
    id: z.number().int().optional(),
    expansion_id: z.number().int().optional(),
    region_id: z.number().int().optional(),
    region: z.string().min(1).optional(),
    slug: z.string().min(1).optional(),
    encounter_id: z.number().int().optional(),
    bracket: z.number().int().optional(),
    difficulty: z.number().int().optional(),
    filter: z.string().optional(),
    partition: z.number().int().optional(),
    server_region: z.string().optional(),
    server_slug: z.string().optional(),
    size: z.number().int().optional(),
    leaderboard: z.enum(LEADERBOARD_RANKS).optional(),
    hard_mode_level: z.enum(HARD_MODE_FILTERS).optional(),
    metric: z.string().optional(),
    include_combatant_info: z.boolean().optional(),
    include_other_players: z.boolean().optional(),
    class_name: z.string().optional(),
    spec_name: z.string().optional(),
    external_buffs: z.enum(EXTERNAL_BUFF_FILTERS).optional(),
    limit: z.number().int().min(1).max(100).default(25),
    page: z.number().int().min(1).default(1),
    ...authOptions,
  })
  .superRefine((val, ctx) => {
    if (val.resource === "subregion" && val.id === undefined) {
      ctx.addIssue({ code: "custom", message: "resource 'subregion' requires id." });
    }
    if (val.resource === "servers" && val.region_id === undefined) {
      ctx.addIssue({ code: "custom", message: "resource 'servers' requires region_id." });
    }
    if (val.resource === "server" && val.id === undefined && (!val.region || !val.slug)) {
      ctx.addIssue({
        code: "custom",
        message: "resource 'server' requires either id or both region and slug.",
      });
    }
    if (val.resource === "zone" && val.id === undefined) {
      ctx.addIssue({ code: "custom", message: "resource 'zone' requires id." });
    }
    if (val.resource === "encounter" && val.id === undefined && val.encounter_id === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "resource 'encounter' requires id (or encounter_id).",
      });
    }
    if (
      (val.resource === "character_rankings" || val.resource === "fight_rankings") &&
      val.encounter_id === undefined &&
      val.id === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: `resource '${val.resource}' requires encounter_id.`,
      });
    }
    if (
      val.resource === "character_rankings" &&
      val.metric !== undefined &&
      !(CHARACTER_RANKING_METRICS as readonly string[]).includes(val.metric)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `metric '${val.metric}' is not valid for resource 'character_rankings' (use CharacterRankingMetricType).`,
      });
    }
    if (
      val.resource === "fight_rankings" &&
      val.metric !== undefined &&
      !(FIGHT_RANKING_METRICS as readonly string[]).includes(val.metric)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `metric '${val.metric}' is not valid for resource 'fight_rankings' (use FightRankingMetricType).`,
      });
    }
  });

export const GameDataInputSchema = z.object({
  resource: z.enum(GAMEDATA_RESOURCES).default("classes"),
  id: z.number().int().optional(),
  faction_id: z.number().int().optional(),
  zone_id: z.number().int().optional(),
  limit: z.number().int().min(1).max(100).default(50),
  page: z.number().int().min(1).default(1),
  ...authOptions,
});

export const UserInputSchema = z
  .object({
    section: z.enum(USER_SECTIONS).default("current"),
    id: z.number().int().optional(),
    ...authOptions,
  })
  .superRefine((val, ctx) => {
    if (val.section === "by_id" && val.id === undefined) {
      ctx.addIssue({ code: "custom", message: "section 'by_id' requires id." });
    }
  });

export const SchemaInputSchema = z.object({
  type_name: z.string().min(1).optional(),
  search: z.string().min(1).optional(),
  use_user_auth: z.boolean().optional(),
});

export const GraphQLInputSchema = z.object({
  query: z.string().min(1),
  variables: z.record(z.string(), z.unknown()).optional(),
  operation_name: z.string().min(1).optional(),
  ...authOptions,
});
