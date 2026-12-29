import { AuthManager, type FetchLike } from "./auth.ts";
import {
  buildCacheKey,
  type CacheStats,
  type CacheTier,
  type RateLimitSnapshot,
  TieredCache,
} from "./cache.ts";
import { CLIENT_API_PATH, type Config, USER_API_PATH } from "./config.ts";
import { type GraphQLErrorItem, sanitizeSecrets, WclfError } from "./errors.ts";
import {
  formatRateLimitHint,
  hintForGraphQLError,
  hintForNotFound,
  USER_TOKEN_INVALID_HINT,
  USER_TOKEN_MISSING_HINT,
} from "./hints.ts";
import { Limiter } from "./limiter.ts";

const REQUEST_TIMEOUT_MS = 15_000;
const RETRY_SERVER_MS = 500;
const MAX_RETRY_AFTER_MS = 10_000;

export interface GraphQLRequest {
  tool: string;
  query: string;
  variables?: Record<string, unknown>;
  operationName?: string;
  cacheTier: CacheTier;
  useUserAuth?: boolean;
  onlySpendUserPoints?: boolean;
  /** Dotted path under `data` used to detect null entity responses (mapped to not_found). */
  extractPath?: string[];
  /** When true, return the full `{ data, errors? }` envelope instead of unwrapping `extractPath`. */
  rawEnvelope?: boolean;
  /** Optional report code whose completion state determines static vs live TTL. */
  reportCode?: string;
  /** Optional hook run on unwrapped successful data to update report completion state. */
  onData?: (data: unknown, cache: TieredCache) => void;
}

export interface UpstreamOptions {
  config: Config;
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

/** Where the active user token came from: startup config, a runtime login, or none yet. */
export type UserTokenSource = "configured" | "login" | null;

interface RawGraphQLResponse {
  data?: Record<string, unknown> | null;
  errors?: GraphQLErrorItem[];
}

function parseRetryAfterMs(header: string | null, nowMs: number): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return asSeconds * 1000;
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    return Math.max(0, asDate - nowMs);
  }
  return undefined;
}

function getByPath(root: unknown, path: string[]): unknown {
  let cursor: unknown = root;
  for (const segment of path) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

function isHtmlResponse(response: Response, bodyText: string): boolean {
  const ct = (response.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("text/html")) return true;
  const trimmed = bodyText.trimStart().toLowerCase();
  return trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html");
}

function isRateLimitPayload(value: unknown): value is Omit<RateLimitSnapshot, "observedAt"> {
  if (value === null || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.limitPerHour === "number" &&
    typeof r.pointsSpentThisHour === "number" &&
    typeof r.pointsResetIn === "number"
  );
}

/**
 * Unified Warcraft Logs Forever GraphQL client.
 * Handles endpoint routing (/api/v2/user vs /api/v2/client), token lifecycle, pacing,
 * volatility-tiered caching, quota snapshots, retries, timeouts, and secret-free telemetry.
 */
export class Upstream {
  readonly config: Config;
  readonly cache: TieredCache;
  private readonly auth: AuthManager;
  private readonly limiter: Limiter;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly logFn: (line: string) => void;
  private rateLimitSnapshot: RateLimitSnapshot | null = null;
  private activeUserToken: string | undefined;
  private activeUserTokenSource: UserTokenSource;
  private activeUserTokenExpiresAt: string | null;
  /** Previous user tokens, kept only so they can still be redacted from errors/logs after a swap. */
  private readonly retiredUserTokens = new Set<string>();
  /** Bumped on every token swap; requests started under an older generation must not be cached. */
  private tokenGeneration = 0;

  constructor(options: UpstreamOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.sleepFn = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.logFn = options.log ?? ((line) => console.error(line));
    this.activeUserToken = options.config.userToken;
    this.activeUserTokenSource = options.config.userToken ? "configured" : null;
    this.activeUserTokenExpiresAt = null;
    this.cache = new TieredCache({ now: this.now });
    this.limiter = new Limiter({ now: this.now, sleep: this.sleepFn });
    this.auth = new AuthManager({
      clientId: options.config.clientId,
      clientSecret: options.config.clientSecret,
      oauthUrl: options.config.oauthUrl,
      fetchImpl: this.fetchImpl,
      now: this.now,
    });
  }

  get secrets(): readonly (string | undefined)[] {
    return [
      this.config.clientSecret,
      this.config.userToken,
      this.activeUserToken,
      ...this.retiredUserTokens,
      this.auth.currentToken,
    ];
  }

  /** The currently active user token (configured or from a runtime login), if any. */
  get userToken(): string | undefined {
    return this.activeUserToken;
  }

  get userTokenSource(): UserTokenSource {
    return this.activeUserTokenSource;
  }

  /** ISO expiry of the active user token when known, otherwise null. Never acted on. */
  get userTokenExpiresAt(): string | null {
    return this.activeUserTokenExpiresAt;
  }

  /**
   * Replaces the active user token with one obtained at runtime (browser login).
   * The next call uses the new token on /api/v2/user; the response cache is emptied
   * and the quota snapshot dropped so nothing fetched under the old token is served.
   * Requests already in flight keep the token they started with and are not cached.
   * The token itself is never logged or returned.
   */
  setUserToken(token: string, expiresAt: string | null = null): void {
    const next = token.trim();
    if (!next) {
      throw new Error("setUserToken requires a non-empty token.");
    }
    if (this.activeUserToken && this.activeUserToken !== next) {
      this.retiredUserTokens.add(this.activeUserToken);
    }
    this.activeUserToken = next;
    this.activeUserTokenSource = "login";
    this.activeUserTokenExpiresAt = expiresAt;
    this.tokenGeneration += 1;
    this.cache.clear();
    this.rateLimitSnapshot = null;
  }

  get effectiveEndpointPath(): string {
    return this.activeUserToken ? USER_API_PATH : CLIENT_API_PATH;
  }

  get lastRateLimit(): RateLimitSnapshot | null {
    return this.rateLimitSnapshot;
  }

  get cacheStats(): CacheStats {
    return this.cache.stats();
  }

  async execute(req: GraphQLRequest): Promise<unknown> {
    const startMs = this.now();
    const generationAtStart = this.tokenGeneration;
    const userTokenAtStart = this.activeUserToken;
    const wantsUserAuth = req.useUserAuth ?? Boolean(userTokenAtStart);

    if (req.onlySpendUserPoints && (!userTokenAtStart || req.useUserAuth === false)) {
      this.emitTelemetry(
        req.tool,
        USER_API_PATH,
        "user_token_missing",
        this.now() - startMs,
        "bypass",
      );
      throw new WclfError({
        code: "user_token_missing",
        message: "only_spend_user_points requires an active user token on /api/v2/user.",
        hint: USER_TOKEN_MISSING_HINT,
      });
    }

    const useUser = wantsUserAuth && Boolean(userTokenAtStart);
    const endpointPath = useUser ? USER_API_PATH : CLIENT_API_PATH;
    const resolvedTier: CacheTier =
      req.cacheTier === "none"
        ? "none"
        : req.reportCode
          ? this.cache.reportTier(req.reportCode)
          : req.cacheTier;

    const cacheKey = buildCacheKey(
      endpointPath,
      Boolean(req.onlySpendUserPoints),
      req.query,
      req.variables,
      req.operationName,
    );

    if (resolvedTier !== "none") {
      const cached = this.cache.get(cacheKey);
      if (cached.hit) {
        this.emitTelemetry(req.tool, endpointPath, 200, this.now() - startMs, "hit");
        return cached.value;
      }
    } else {
      this.cache.recordBypass();
    }

    const url = `${this.config.baseUrl}${endpointPath}`;
    const cacheOutcome = resolvedTier === "none" ? "bypass" : "miss";

    let raw: RawGraphQLResponse;
    try {
      raw = await this.limiter.schedule(() =>
        this.fetchGraphQLWithRetry(url, endpointPath, useUser, req, userTokenAtStart),
      );
    } catch (err) {
      const code = err instanceof WclfError ? (err.status ?? err.code) : "error";
      this.emitTelemetry(req.tool, endpointPath, code, this.now() - startMs, cacheOutcome);
      throw err;
    }

    const swappedDuringFlight = generationAtStart !== this.tokenGeneration;

    if (!swappedDuringFlight && raw.data && isRateLimitPayload(raw.data.rateLimitData)) {
      const r = raw.data.rateLimitData;
      this.rateLimitSnapshot = {
        limitPerHour: r.limitPerHour,
        pointsSpentThisHour: r.pointsSpentThisHour,
        pointsResetIn: r.pointsResetIn,
        databaseLimitPerHour:
          typeof r.databaseLimitPerHour === "number" ? r.databaseLimitPerHour : 0,
        databasePointsSpentThisHour:
          typeof r.databasePointsSpentThisHour === "number" ? r.databasePointsSpentThisHour : 0,
        userHasRemainingPoints:
          typeof r.userHasRemainingPoints === "boolean" ? r.userHasRemainingPoints : null,
        userPointsResetIn: typeof r.userPointsResetIn === "number" ? r.userPointsResetIn : null,
        observedAt: new Date(this.now()).toISOString(),
      };
    }

    const hasErrors = Array.isArray(raw.errors) && raw.errors.length > 0;
    const hasData = raw.data !== undefined && raw.data !== null;
    const extracted =
      hasData && req.extractPath && req.extractPath.length > 0
        ? getByPath(raw.data, req.extractPath)
        : raw.data;
    const extractedIsNull =
      Boolean(req.extractPath && req.extractPath.length > 0) &&
      (extracted === null || extracted === undefined);

    if (hasErrors && (!hasData || extractedIsNull)) {
      const messages = (raw.errors ?? []).map((e) => e.message);
      const code = this.classifyGraphQLErrorCode(messages);
      const hint = hintForGraphQLError(req.tool, messages);
      this.emitTelemetry(req.tool, endpointPath, code, this.now() - startMs, cacheOutcome);
      throw new WclfError({
        code,
        message: messages.join("; ") || "Warcraft Logs returned a GraphQL error.",
        hint,
        graphqlErrors: raw.errors,
      });
    }

    // Preserve partial data + errors verbatim without caching
    if (hasErrors && hasData) {
      this.emitTelemetry(
        req.tool,
        endpointPath,
        "partial_error",
        this.now() - startMs,
        cacheOutcome,
      );
      return { data: raw.data, errors: raw.errors };
    }

    if (req.rawEnvelope) {
      const envelope = { data: raw.data ?? null };
      if (!swappedDuringFlight && resolvedTier !== "none") {
        this.cache.set(cacheKey, envelope, resolvedTier);
      }
      this.emitTelemetry(req.tool, endpointPath, 200, this.now() - startMs, cacheOutcome);
      return envelope;
    }

    if (extracted === null || extracted === undefined) {
      this.emitTelemetry(req.tool, endpointPath, "not_found", this.now() - startMs, cacheOutcome);
      throw new WclfError({
        code: "not_found",
        message: `Requested record was not found (${req.tool}).`,
        hint: hintForNotFound(req.tool),
      });
    }

    // Allow callers to record report completion metadata from the response
    if (!swappedDuringFlight && req.onData) {
      req.onData(extracted, this.cache);
    }

    // Re-evaluate tier if onData just marked this report as finished
    const finalTier: CacheTier =
      req.cacheTier === "none"
        ? "none"
        : req.reportCode
          ? this.cache.reportTier(req.reportCode)
          : resolvedTier;

    if (!swappedDuringFlight && finalTier !== "none") {
      this.cache.set(cacheKey, extracted, finalTier);
    }
    this.emitTelemetry(req.tool, endpointPath, 200, this.now() - startMs, cacheOutcome);
    return extracted;
  }

  private classifyGraphQLErrorCode(messages: string[]): WclfError["code"] {
    const joined = messages.join(" ").toLowerCase();
    if (
      joined.includes("rate limit") ||
      joined.includes("too many points") ||
      joined.includes("out of points") ||
      joined.includes("database point") ||
      joined.includes("onlyspenduserpoints")
    ) {
      return "rate_limit";
    }
    return "graphql_error";
  }

  private async fetchGraphQLWithRetry(
    url: string,
    endpointPath: string,
    useUser: boolean,
    req: GraphQLRequest,
    userTokenAtStart: string | undefined,
  ): Promise<RawGraphQLResponse> {
    let retried = false;
    const payload = JSON.stringify({
      query: req.query,
      ...(req.variables ? { variables: req.variables } : {}),
      ...(req.operationName ? { operationName: req.operationName } : {}),
    });

    while (true) {
      const token = useUser ? (userTokenAtStart as string) : await this.auth.getToken();
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: payload,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
          throw new WclfError({
            code: "timeout",
            message: `Request to ${endpointPath} timed out after ${REQUEST_TIMEOUT_MS / 1000}s.`,
          });
        }
        throw new WclfError({
          code: "network",
          message: `Network error calling Warcraft Logs endpoint ${endpointPath}.`,
        });
      }

      // User token auth errors never retry
      if (useUser && (response.status === 401 || response.status === 403)) {
        throw new WclfError({
          code: "user_token_invalid",
          status: response.status,
          message: `Warcraft Logs rejected the active user token on ${endpointPath} (HTTP ${response.status}).`,
          hint: USER_TOKEN_INVALID_HINT,
        });
      }

      // App token 401: refresh once and retry
      if (!useUser && response.status === 401) {
        if (!retried) {
          retried = true;
          this.auth.invalidate();
          continue;
        }
        throw new WclfError({
          code: "unauthorized",
          status: 401,
          message: "Warcraft Logs rejected client-credentials token after refresh.",
          hint: "Verify WCL_CLIENT_ID and WCL_CLIENT_SECRET at https://forever.warcraftlogs.com/api/clients/.",
        });
      }

      // Rate limit 429
      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), this.now());
        if (!retried && retryAfterMs !== undefined && retryAfterMs <= MAX_RETRY_AFTER_MS) {
          retried = true;
          await this.sleepFn(retryAfterMs);
          continue;
        }
        const retryAfterSec =
          retryAfterMs !== undefined ? Math.ceil(retryAfterMs / 1000) : undefined;
        throw new WclfError({
          code: "rate_limit",
          status: 429,
          message:
            retryAfterSec !== undefined
              ? `Warcraft Logs rate limit exceeded (HTTP 429, retry after ${retryAfterSec}s).`
              : "Warcraft Logs rate limit exceeded (HTTP 429).",
          hint: formatRateLimitHint(this.rateLimitSnapshot, retryAfterSec),
        });
      }

      // Transient 5xx retry once
      if (
        response.status === 500 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504
      ) {
        if (!retried) {
          retried = true;
          await this.sleepFn(RETRY_SERVER_MS);
          continue;
        }
        throw new WclfError({
          code: "upstream",
          status: response.status,
          message: `Warcraft Logs returned HTTP ${response.status} on ${endpointPath}.`,
        });
      }

      const bodyText = await response.text();

      // Observed Forever edge quirk: cold-token HTML 404 page; retry once after 500 ms
      if (response.status === 404 && isHtmlResponse(response, bodyText)) {
        if (!retried) {
          retried = true;
          await this.sleepFn(RETRY_SERVER_MS);
          continue;
        }
        throw new WclfError({
          code: "upstream",
          status: 404,
          message: `Warcraft Logs returned an HTML 404 edge response on ${endpointPath}.`,
        });
      }

      // Rejected user tokens answer JSON 404 (not 401/403) on /api/v2/user; never retry
      if (useUser && response.status === 404) {
        throw new WclfError({
          code: "user_token_invalid",
          status: 404,
          message: `Warcraft Logs rejected the active user token on ${endpointPath} (HTTP 404).`,
          hint: USER_TOKEN_INVALID_HINT,
        });
      }

      if (!response.ok) {
        const snippet = sanitizeSecrets(bodyText.slice(0, 300), this.secrets);
        throw new WclfError({
          code: response.status === 404 ? "not_found" : "upstream",
          status: response.status,
          message: snippet
            ? `Warcraft Logs HTTP ${response.status}: ${snippet}`
            : `Warcraft Logs returned HTTP ${response.status} on ${endpointPath}.`,
        });
      }

      try {
        return JSON.parse(bodyText) as RawGraphQLResponse;
      } catch {
        throw new WclfError({
          code: "upstream",
          status: response.status,
          message: `Warcraft Logs returned non-JSON response on ${endpointPath}.`,
        });
      }
    }
  }

  private emitTelemetry(
    tool: string,
    endpointPath: string,
    status: number | string,
    durationMs: number,
    cache: "hit" | "miss" | "bypass",
  ): void {
    const line = JSON.stringify({
      tool,
      endpoint: endpointPath,
      status,
      duration_ms: Math.max(0, Math.round(durationMs)),
      cache,
    });
    this.logFn(sanitizeSecrets(line, this.secrets));
  }
}
