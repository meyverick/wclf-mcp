import { parseConfig } from "../../src/config.ts";
import { guardReadOnlyGraphQL } from "../../src/graphql-guard.ts";
import { buildGameDataRequest, buildWorldRequest, RATE_LIMIT_QUERY } from "../../src/queries.ts";
import { inspectSchema } from "../../src/schema-tool.ts";
import { GameDataInputSchema, WorldInputSchema } from "../../src/schemas.ts";
import { Upstream } from "../../src/upstream.ts";

const parsed = parseConfig(process.argv.slice(2), process.env);
if (parsed.kind !== "ok") {
  console.error(parsed.kind === "error" ? parsed.message : parsed.text);
  process.exit(1);
}

const upstream = new Upstream({ config: parsed.config });

interface CheckResult {
  name: string;
  status: "OK" | "FAIL";
  detail: string;
}

const results: CheckResult[] = [];

async function runCheck(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const detail = await fn();
    results.push({ name, status: "OK", detail });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, status: "FAIL", detail });
  }
}

await runCheck("rateLimitData (live)", async () => {
  const data = (await upstream.execute({
    tool: "wclf_status",
    query: RATE_LIMIT_QUERY,
    cacheTier: "none",
  })) as {
    rateLimitData: {
      limitPerHour: number;
      pointsSpentThisHour: number;
      databaseLimitPerHour: number;
      databasePointsSpentThisHour: number;
    };
  };
  const r = data.rateLimitData;
  return `app ${r.pointsSpentThisHour}/${r.limitPerHour}, db ${r.databasePointsSpentThisHour}/${r.databaseLimitPerHour}`;
});

await runCheck("wclf_world expansions", async () => {
  const exps = (await upstream.execute(
    buildWorldRequest(WorldInputSchema.parse({ resource: "expansions" })),
  )) as Array<{ id: number; name: string }>;
  return `${exps.length} expansion(s): ${exps.map((e) => `${e.id}:${e.name}`).join(", ")}`;
});

await runCheck("wclf_world regions", async () => {
  const regions = (await upstream.execute(
    buildWorldRequest(WorldInputSchema.parse({ resource: "regions" })),
  )) as Array<{ id: number; slug: string }>;
  return regions.map((r) => `${r.slug}(${r.id})`).join(", ");
});

await runCheck("wclf_gamedata classes", async () => {
  const classes = (await upstream.execute(
    buildGameDataRequest(GameDataInputSchema.parse({ resource: "classes" })),
  )) as Array<{ name: string }>;
  return `${classes.length} classes`;
});

await runCheck("wclf_schema root", async () => {
  const s = (await inspectSchema(upstream, {})) as { total_types: number; root_fields: unknown[] };
  return `${s.total_types} types, ${s.root_fields.length} root fields`;
});

await runCheck("wclf_graphql read-only", async () => {
  const guarded = guardReadOnlyGraphQL("query { worldData { expansions { id } } }");
  const env = (await upstream.execute({
    tool: "wclf_graphql",
    query: guarded.query,
    cacheTier: "static",
    rawEnvelope: true,
  })) as { data: unknown };
  return env.data ? "envelope returned" : "empty data";
});

let failed = 0;
for (const r of results) {
  if (r.status === "FAIL") failed += 1;
  process.stdout.write(`${r.status.padEnd(4)}  ${r.name.padEnd(26)}  ${r.detail}\n`);
}
process.exit(failed > 0 ? 1 : 0);
