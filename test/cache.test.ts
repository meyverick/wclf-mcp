import { describe, expect, test } from "bun:test";
import { buildCacheKey, CACHE_TTLS, FINISHED_REPORT_AGE_MS, TieredCache } from "../src/cache.ts";

describe("TieredCache", () => {
  test("respects static (24h), dynamic (30m), live (5m), and none tiers", () => {
    let nowMs = 1_000_000;
    const cache = new TieredCache({ now: () => nowMs });

    cache.set("static-k", { a: 1 }, "static");
    cache.set("dyn-k", { b: 2 }, "dynamic");
    cache.set("live-k", { c: 3 }, "live");
    cache.set("none-k", { d: 4 }, "none");

    expect(cache.get("none-k").hit).toBe(false);

    nowMs += CACHE_TTLS.live + 1;
    expect(cache.get("live-k").hit).toBe(false);
    expect(cache.get("dyn-k").hit).toBe(true);
    expect(cache.get("static-k").hit).toBe(true);

    nowMs += CACHE_TTLS.dynamic;
    expect(cache.get("dyn-k").hit).toBe(false);
    expect(cache.get("static-k").hit).toBe(true);

    nowMs += CACHE_TTLS.static;
    expect(cache.get("static-k").hit).toBe(false);
  });

  test("clear() empties cached entries", () => {
    const cache = new TieredCache();
    cache.set("keep", { a: 1 }, "static");
    cache.set("drop", { b: 2 }, "dynamic");
    expect(cache.get("keep").hit).toBe(true);
    expect(cache.stats().entries).toBe(2);

    cache.clear();

    expect(cache.stats().entries).toBe(0);
    expect(cache.get("keep").hit).toBe(false);
    expect(cache.get("drop").hit).toBe(false);
    // Clearing an already-empty cache is a no-op, and new entries still work.
    cache.clear();
    cache.set("after", { c: 3 }, "static");
    expect(cache.get("after")).toEqual({ hit: true, value: { c: 3 } });
  });

  test("evicts oldest entry when bounded capacity is reached", () => {
    const cache = new TieredCache({ maxEntries: 2 });
    cache.set("k1", 1, "static");
    cache.set("k2", 2, "static");
    cache.set("k3", 3, "static");
    expect(cache.get("k1").hit).toBe(false);
    expect(cache.get("k2").hit).toBe(true);
    expect(cache.get("k3").hit).toBe(true);
  });

  test("separates keys by endpoint, directive, and canonical variables", () => {
    const q1 = "query { worldData { zones { id } } }";
    const q2 = "query  {  worldData  { zones { id } } }";
    expect(buildCacheKey("/api/v2/client", false, q1, { b: 2, a: 1 })).toBe(
      buildCacheKey("/api/v2/client", false, q2, { a: 1, b: 2 }),
    );
    expect(buildCacheKey("/api/v2/client", false, q1)).not.toBe(
      buildCacheKey("/api/v2/user", false, q1),
    );
    expect(buildCacheKey("/api/v2/user", false, q1)).not.toBe(
      buildCacheKey("/api/v2/user", true, q1),
    );
  });

  test("promotes finished reports (>2h old, no inProgress) to static tier", () => {
    const nowMs = 100_000_000;
    const cache = new TieredCache({ now: () => nowMs });

    expect(cache.reportTier("unknown")).toBe("live");

    cache.recordReportState("old-done", nowMs - FINISHED_REPORT_AGE_MS - 1000, false);
    expect(cache.reportTier("old-done")).toBe("static");

    cache.recordReportState("old-active", nowMs - FINISHED_REPORT_AGE_MS - 1000, true);
    expect(cache.reportTier("old-active")).toBe("live");

    cache.recordReportState("recent", nowMs - 10_000, false);
    expect(cache.reportTier("recent")).toBe("live");
  });
});
