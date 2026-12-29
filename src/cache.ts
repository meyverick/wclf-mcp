export type CacheTier = "static" | "dynamic" | "live" | "none";

export const CACHE_TTLS: Record<Exclude<CacheTier, "none">, number> = {
  static: 86_400_000, // 24 hours / session lifetime
  dynamic: 1_800_000, // 30 minutes
  live: 300_000, // 5 minutes
};

export const MAX_CACHE_ENTRIES = 500;
export const MAX_COMPLETION_ENTRIES = 200;
export const FINISHED_REPORT_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface RateLimitSnapshot {
  limitPerHour: number;
  pointsSpentThisHour: number;
  pointsResetIn: number;
  databaseLimitPerHour: number;
  databasePointsSpentThisHour: number;
  userHasRemainingPoints: boolean | null;
  userPointsResetIn: number | null;
  observedAt: string;
}

export interface ReportCompletionState {
  finished: boolean;
  endTime: number;
  hasInProgressFight: boolean;
}

interface CacheEntry {
  value: unknown;
  tier: Exclude<CacheTier, "none">;
  expiresAt: number;
}

export interface CacheStats {
  entries: number;
  max_entries: number;
  hits: number;
  misses: number;
  bypasses: number;
  tracked_reports: number;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim();
}

export function buildCacheKey(
  endpointPath: string,
  onlySpendUserPoints: boolean,
  query: string,
  variables?: Record<string, unknown>,
  operationName?: string,
): string {
  const varsJson = JSON.stringify(canonicalize(variables ?? {}));
  return `${endpointPath}|${onlySpendUserPoints ? "userOnly" : "default"}|${operationName ?? ""}|${normalizeQuery(query)}|${varsJson}`;
}

/**
 * Bounded LRU in-memory response cache with volatility tiers and report completion tracking.
 * Writes nothing to disk.
 */
export class TieredCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly reports = new Map<string, ReportCompletionState>();
  private readonly maxEntries: number;
  private readonly maxReports: number;
  private readonly now: () => number;

  private hits = 0;
  private misses = 0;
  private bypasses = 0;

  constructor(options: { maxEntries?: number; maxReports?: number; now?: () => number } = {}) {
    this.maxEntries = options.maxEntries ?? MAX_CACHE_ENTRIES;
    this.maxReports = options.maxReports ?? MAX_COMPLETION_ENTRIES;
    this.now = options.now ?? (() => Date.now());
  }

  get(key: string): { hit: true; value: unknown } | { hit: false } {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return { hit: false };
    }
    if (this.now() >= entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return { hit: false };
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return { hit: true, value: entry.value };
  }

  set(key: string, value: unknown, tier: CacheTier): void {
    if (tier === "none") return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      tier,
      expiresAt: this.now() + CACHE_TTLS[tier],
    });
  }

  recordBypass(): void {
    this.bypasses += 1;
  }

  /**
   * Empties all cached responses (e.g. after the active user token changes,
   * so no answer fetched under the previous token is served again).
   * Report-completion tracking and cumulative hit/miss counters are retained.
   */
  clear(): void {
    this.store.clear();
  }

  recordReportState(code: string, endTime: number | undefined, hasInProgressFight: boolean): void {
    if (!code || typeof endTime !== "number" || !Number.isFinite(endTime)) return;
    const finished = !hasInProgressFight && this.now() - endTime > FINISHED_REPORT_AGE_MS;
    if (this.reports.has(code)) {
      this.reports.delete(code);
    } else if (this.reports.size >= this.maxReports) {
      const oldest = this.reports.keys().next().value;
      if (oldest !== undefined) this.reports.delete(oldest);
    }
    this.reports.set(code, { finished, endTime, hasInProgressFight });
  }

  reportTier(code: string): "static" | "live" {
    const state = this.reports.get(code);
    if (!state) return "live";
    if (!state.hasInProgressFight && this.now() - state.endTime > FINISHED_REPORT_AGE_MS) {
      return "static";
    }
    return "live";
  }

  stats(): CacheStats {
    return {
      entries: this.store.size,
      max_entries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      bypasses: this.bypasses,
      tracked_reports: this.reports.size,
    };
  }
}
