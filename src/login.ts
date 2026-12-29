import { randomBytes } from "node:crypto";
import type { FetchLike } from "./auth.ts";
import type { Config } from "./config.ts";
import { sanitizeSecrets, WclfError } from "./errors.ts";

export const LOGIN_PORT = 8765;
export const CALLBACK_PATH = "/callback";
export const LOGIN_WAIT_MS = 45_000;
export const LOGIN_ATTEMPT_TTL_MS = 300_000;

const EXCHANGE_TIMEOUT_MS = 15_000;

export type BrowserOpener = (url: string) => void | Promise<void>;
export type TimerHandle = ReturnType<typeof setTimeout>;
export type SetTimer = (fn: () => void, ms: number) => TimerHandle;
export type ClearTimer = (handle: TimerHandle) => void;
export interface SpawnStdioOptions {
  stdin: "ignore";
  stdout: "ignore";
  stderr: "ignore";
}

export type SpawnLike = (command: string, args: string[], options: SpawnStdioOptions) => void;

/** Anything that can receive a freshly obtained user token (Upstream in production). */
export interface UserTokenSink {
  setUserToken(token: string, expiresAt: string | null): void;
}

export interface LoginManagerOptions {
  config: Config;
  onToken: UserTokenSink;
  fetchImpl?: FetchLike;
  openBrowser?: BrowserOpener;
  port?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
  log?: (line: string) => void;
}

export type LoginResult =
  | { status: "authenticated"; expires_at: string | null }
  | { status: "pending"; authorization_url: string; note: string };

type SettledOutcome =
  | { kind: "authenticated"; expiresAt: string | null }
  | { kind: "failed"; error: WclfError }
  | { kind: "expired" };

interface Attempt {
  state: string;
  authorizationUrl: string;
  startedAtMs: number;
  expiresAtMs: number;
  server: ReturnType<typeof Bun.serve> | null;
  timer: TimerHandle | null;
  callbackHandled: boolean;
  browserFailed: boolean;
  settled: boolean;
  outcome: SettledOutcome | null;
  delivered: boolean;
  resolveOutcome: (outcome: SettledOutcome) => void;
  outcomePromise: Promise<SettledOutcome>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function defaultSetTimer(fn: () => void, ms: number): TimerHandle {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return timer;
}

function defaultClearTimer(handle: TimerHandle): void {
  clearTimeout(handle);
}

/**
 * Per-OS browser opener command: the authorization URL is passed as a single
 * argument with no shell, so `&` characters in the URL are never split.
 */
export function browserCommand(platform: string, url: string): { command: string; args: string[] } {
  switch (platform) {
    case "win32":
      return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
    case "darwin":
      return { command: "open", args: [url] };
    default:
      return { command: "xdg-open", args: [url] };
  }
}

export function createBrowserOpener(
  options: { platform?: string; spawnImpl?: SpawnLike } = {},
): BrowserOpener {
  const platform = options.platform ?? process.platform;
  const spawnImpl: SpawnLike =
    options.spawnImpl ??
    ((command, args, stdio) => {
      const proc = Bun.spawn([command, ...args], stdio);
      proc.unref?.();
    });
  return (url) => {
    const { command, args } = browserCommand(platform, url);
    spawnImpl(command, args, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  };
}

function loginFailed(message: string): WclfError {
  return new WclfError({ code: "login_failed", message });
}

function parseRetryAfterSeconds(header: string | null, nowMs: number): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.ceil(asSeconds);
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    return Math.max(0, Math.ceil((asDate - nowMs) / 1000));
  }
  return null;
}

function completionPage(title: string, message: string): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<title>${title}</title></head><body>`,
    `<h1>${title}</h1>`,
    `<p>${message}</p>`,
    "<p>You can close this tab.</p>",
    "<script>window.close();</script>",
    "</body></html>",
  ].join("\n");
}

function pageResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

const SUCCESS_PAGE = completionPage(
  "Login successful",
  "Warcraft Logs login succeeded. Return to your assistant — the new user token is already active in the running server.",
);

const FAILURE_PAGE = completionPage(
  "Login failed",
  "Warcraft Logs login failed. Return to your assistant and try calling wclf_login again.",
);

/**
 * Owns the single browser-login attempt: loopback listener, state check, code
 * exchange and outcome delivery. A login() call waits up to 45s for the
 * browser redirect, then returns "pending"; the attempt stays open for
 * 5 minutes and later calls join it or collect its outcome. The token is held
 * in memory only (via setUserToken on the sink) and never logged or returned.
 * Listener and timers are unref'd/cleared so they never keep the server
 * process alive after the MCP client disconnects.
 */
export class LoginManager {
  private readonly config: Config;
  private readonly onToken: UserTokenSink;
  private readonly fetchImpl: FetchLike;
  private readonly openBrowser: BrowserOpener;
  private readonly port: number;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly setTimerFn: SetTimer;
  private readonly clearTimerFn: ClearTimer;
  private readonly logFn: (line: string) => void;
  private current: Attempt | null = null;

  constructor(options: LoginManagerOptions) {
    this.config = options.config;
    this.onToken = options.onToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.openBrowser = options.openBrowser ?? createBrowserOpener();
    this.port = options.port ?? LOGIN_PORT;
    this.now = options.now ?? (() => Date.now());
    this.sleepFn = options.sleep ?? defaultSleep;
    this.setTimerFn = options.setTimer ?? defaultSetTimer;
    this.clearTimerFn = options.clearTimer ?? defaultClearTimer;
    this.logFn = options.log ?? ((line) => console.error(line));
  }

  /** True while an attempt is open and has not produced an outcome yet. */
  get pending(): boolean {
    const attempt = this.current;
    return (
      attempt !== null &&
      !attempt.settled &&
      (attempt.callbackHandled || this.now() < attempt.expiresAtMs)
    );
  }

  /** Actual bound port of the open listener (differs from the configured port only in tests using port 0). */
  get listenerPort(): number | null {
    return this.current?.server?.port ?? null;
  }

  redirectUri(): string {
    return `http://127.0.0.1:${this.port}${CALLBACK_PATH}`;
  }

  async login(): Promise<LoginResult> {
    let attempt = this.current;

    if (attempt && !attempt.settled && this.now() >= attempt.expiresAtMs) {
      this.expire(attempt);
      // Expiry is a no-op while a callback exchange is in flight; only a
      // settled (actually expired) attempt is discarded and replaced.
      if (attempt.settled) {
        attempt = null;
      }
    }

    if (attempt?.settled && !attempt.delivered) {
      const outcome = attempt.outcome ?? { kind: "expired" as const };
      this.markDelivered(attempt);
      return this.outcomeResult(attempt, outcome);
    }

    let startedHere = false;
    if (!attempt) {
      attempt = await this.startAttempt();
      startedHere = true;
    }

    if (attempt.settled && !attempt.delivered) {
      const outcome = attempt.outcome ?? { kind: "expired" as const };
      this.markDelivered(attempt);
      return this.outcomeResult(attempt, outcome);
    }

    // Only the call that started the attempt returns at once when the browser
    // could not be opened; later calls join and wait on the same attempt.
    if (startedHere && attempt.browserFailed) {
      return this.pendingResult(attempt, { browserFailed: true });
    }

    const waited = await Promise.race([
      attempt.outcomePromise,
      this.sleepFn(LOGIN_WAIT_MS).then(() => null),
    ]);

    if (waited === null) {
      return this.pendingResult(attempt);
    }
    if (!attempt.delivered) {
      this.markDelivered(attempt);
    }
    return this.outcomeResult(attempt, waited);
  }

  /** Stops any open attempt and its listener/timer. Safe to call repeatedly. */
  dispose(): void {
    const attempt = this.current;
    if (!attempt) return;
    this.current = null;
    this.clearAttemptTimer(attempt);
    this.stopAttemptServer(attempt);
    if (!attempt.settled) {
      attempt.settled = true;
      attempt.outcome = { kind: "expired" };
      attempt.resolveOutcome({ kind: "expired" });
    }
  }

  private async startAttempt(): Promise<Attempt> {
    const state = randomBytes(32).toString("hex");
    const query = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.redirectUri(),
      response_type: "code",
      state,
    });
    const authorizationUrl = `${this.config.baseUrl}/oauth/authorize?${query.toString()}`;

    let server: ReturnType<typeof Bun.serve>;
    try {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: this.port,
        fetch: (req) => this.handleCallback(req),
      });
    } catch {
      throw loginFailed(
        `Browser login could not start because port ${this.port} is already in use or unavailable on 127.0.0.1. Close the program using port ${this.port} and try wclf_login again.`,
      );
    }
    server.unref?.();

    const startedAtMs = this.now();
    let resolveOutcome: (outcome: SettledOutcome) => void = () => {};
    const outcomePromise = new Promise<SettledOutcome>((resolve) => {
      resolveOutcome = resolve;
    });
    const attempt: Attempt = {
      state,
      authorizationUrl,
      startedAtMs,
      expiresAtMs: startedAtMs + LOGIN_ATTEMPT_TTL_MS,
      server,
      timer: null,
      callbackHandled: false,
      browserFailed: false,
      settled: false,
      outcome: null,
      delivered: false,
      resolveOutcome,
      outcomePromise,
    };
    this.current = attempt;
    attempt.timer = this.setTimerFn(() => this.expire(attempt), LOGIN_ATTEMPT_TTL_MS);

    try {
      await this.openBrowser(authorizationUrl);
    } catch {
      attempt.browserFailed = true;
    }
    return attempt;
  }

  private async handleCallback(req: Request): Promise<Response> {
    const attempt = this.current;
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return new Response("Bad request.\n", {
        status: 400,
        headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      });
    }

    if (url.pathname !== CALLBACK_PATH) {
      return new Response("Not found.\n", {
        status: 404,
        headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      });
    }

    if (!attempt || attempt.settled) {
      return pageResponse(
        409,
        completionPage(
          "Login already finished",
          "This login attempt has already finished. Please return to your assistant.",
        ),
      );
    }

    // A missing or wrong state never ends the attempt and never sends a token request.
    if (url.searchParams.get("state") !== attempt.state) {
      return pageResponse(
        400,
        completionPage(
          "Login failed",
          "This login link was not recognised. The login attempt is still open — please use the authorization link from your assistant.",
        ),
      );
    }

    if (attempt.callbackHandled) {
      return pageResponse(409, FAILURE_PAGE);
    }
    attempt.callbackHandled = true;

    if (url.searchParams.has("error")) {
      const outcome: SettledOutcome = {
        kind: "failed",
        error: loginFailed(
          "Warcraft Logs login was denied: access was not granted. The previous user token is unchanged; call wclf_login to try again.",
        ),
      };
      this.settle(attempt, outcome);
      return pageResponse(400, FAILURE_PAGE);
    }

    const code = url.searchParams.get("code");
    if (!code) {
      const outcome: SettledOutcome = {
        kind: "failed",
        error: loginFailed(
          "Warcraft Logs redirect did not include an authorization code. The previous user token is unchanged; call wclf_login to try again.",
        ),
      };
      this.settle(attempt, outcome);
      return pageResponse(400, FAILURE_PAGE);
    }

    const outcome = await this.exchangeCode(code);
    this.settle(attempt, outcome);
    return outcome.kind === "authenticated"
      ? pageResponse(200, SUCCESS_PAGE)
      : pageResponse(400, FAILURE_PAGE);
  }

  private async exchangeCode(code: string): Promise<SettledOutcome> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.redirectUri(),
    });
    const basic = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString(
      "base64",
    );

    let response: Response;
    try {
      response = await this.fetchImpl(this.config.oauthUrl, {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: body.toString(),
        signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut =
        err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      return {
        kind: "failed",
        error: loginFailed(
          `Warcraft Logs login token exchange ${timedOut ? "timed out" : "could not be reached"}. The previous user token is unchanged; call wclf_login to try again.`,
        ),
      };
    }

    if (response.status === 429) {
      const retryAfter = parseRetryAfterSeconds(response.headers.get("retry-after"), this.now());
      return {
        kind: "failed",
        error: loginFailed(
          retryAfter !== null
            ? `Warcraft Logs rate limited the login token exchange (HTTP 429, retry after ${retryAfter}s). The previous user token is unchanged; call wclf_login again later.`
            : "Warcraft Logs rate limited the login token exchange (HTTP 429). The previous user token is unchanged; call wclf_login again later.",
        ),
      };
    }

    if (!response.ok) {
      return {
        kind: "failed",
        error: loginFailed(
          `Warcraft Logs rejected the login token exchange (HTTP ${response.status}). The previous user token is unchanged; call wclf_login to try again.`,
        ),
      };
    }

    let parsed: { access_token?: unknown; expires_in?: unknown };
    try {
      parsed = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    } catch {
      return {
        kind: "failed",
        error: loginFailed(
          "Warcraft Logs login token exchange returned invalid JSON. The previous user token is unchanged; call wclf_login to try again.",
        ),
      };
    }

    const token = parsed.access_token;
    if (typeof token !== "string" || token.length === 0) {
      return {
        kind: "failed",
        error: loginFailed(
          "Warcraft Logs login token exchange did not return an access token. The previous user token is unchanged; call wclf_login to try again.",
        ),
      };
    }

    const expiresIn = parsed.expires_in;
    const expiresAt =
      typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0
        ? new Date(this.now() + expiresIn * 1000).toISOString()
        : null;

    // Any refresh_token in the response is deliberately ignored: never stored or logged.
    this.onToken.setUserToken(token, expiresAt);
    return { kind: "authenticated", expiresAt };
  }

  private settle(attempt: Attempt, outcome: SettledOutcome): void {
    if (attempt.settled) return;
    attempt.settled = true;
    attempt.outcome = outcome;
    this.clearAttemptTimer(attempt);
    this.stopAttemptServer(attempt);
    this.emitTelemetry(attempt, outcome);
    attempt.resolveOutcome(outcome);
  }

  private expire(attempt: Attempt): void {
    // Once a redirect is being handled, the exchange (with its own timeout)
    // owns the outcome — expiry must not settle the attempt underneath it.
    if (attempt.settled || attempt.callbackHandled) return;
    attempt.settled = true;
    attempt.outcome = { kind: "expired" };
    this.clearAttemptTimer(attempt);
    this.stopAttemptServer(attempt);
    if (this.current === attempt) {
      this.current = null;
    }
    this.emitTelemetry(attempt, { kind: "expired" });
    attempt.resolveOutcome({ kind: "expired" });
  }

  private markDelivered(attempt: Attempt): void {
    attempt.delivered = true;
    if (this.current === attempt) {
      this.current = null;
    }
  }

  private outcomeResult(attempt: Attempt, outcome: SettledOutcome): LoginResult {
    if (outcome.kind === "authenticated") {
      return { status: "authenticated", expires_at: outcome.expiresAt };
    }
    if (outcome.kind === "failed") {
      throw outcome.error;
    }
    return this.pendingResult(attempt, { expired: true });
  }

  private pendingResult(
    attempt: Attempt,
    options: { browserFailed?: boolean; expired?: boolean } = {},
  ): LoginResult {
    const note = options.expired
      ? "This login attempt expired after 5 minutes without a browser response, so its authorization_url is no longer valid. Call wclf_login again to start a new login."
      : options.browserFailed
        ? `The browser could not be opened automatically. Ask the user to open authorization_url, authorize there, then call wclf_login again. If the browser shows an error page, the redirect URI ${this.redirectUri()} must be registered on the Warcraft Logs API client.`
        : `Ask the user to authorize in the browser, then call wclf_login again to check the result. If the browser shows an error page, the redirect URI ${this.redirectUri()} must be registered on the Warcraft Logs API client at https://forever.warcraftlogs.com/api/clients/.`;
    return {
      status: "pending",
      authorization_url: attempt.authorizationUrl,
      note,
    };
  }

  private clearAttemptTimer(attempt: Attempt): void {
    if (attempt.timer !== null) {
      this.clearTimerFn(attempt.timer);
      attempt.timer = null;
    }
  }

  private stopAttemptServer(attempt: Attempt): void {
    const server = attempt.server;
    attempt.server = null;
    if (server) {
      try {
        server.stop();
      } catch {
        // Listener already gone; nothing to clean up.
      }
    }
  }

  private emitTelemetry(attempt: Attempt, outcome: SettledOutcome): void {
    const status = outcome.kind === "authenticated" ? 200 : "login_failed";
    const line = JSON.stringify({
      tool: "wclf_login",
      endpoint: CALLBACK_PATH,
      status,
      duration_ms: Math.max(0, Math.round(this.now() - attempt.startedAtMs)),
      cache: "bypass",
    });
    this.logFn(sanitizeSecrets(line, [this.config.clientSecret]));
  }
}
