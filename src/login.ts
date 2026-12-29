import { randomBytes } from "node:crypto";
import type { FetchLike } from "./auth.ts";
import type { Config } from "./config.ts";
import { sanitizeSecrets, WclfError } from "./errors.ts";

export const LOGIN_PORT = 8765;
export const CALLBACK_PATH = "/callback";
export const START_PATH = "/start";
/** How long a login() call waits for the browser to request /start. */
export const LOGIN_START_WAIT_MS = 15_000;
/** How long a login() call waits for the outcome after /start was requested. */
export const LOGIN_REDIRECT_WAIT_MS = 5_000;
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

export interface LoginOptions {
  /** MCP cancellation: aborting stops this call waiting (the attempt stays open). */
  signal?: AbortSignal;
}

type SettledOutcome =
  | { kind: "authenticated"; expiresAt: string | null }
  | { kind: "failed"; error: WclfError }
  | { kind: "expired" };

interface Attempt {
  state: string;
  startKey: string;
  authorizationUrl: string;
  startUrl: string;
  startRequested: boolean;
  startPromise: Promise<void>;
  resolveStart: () => void;
  startedAtMs: number;
  expiresAtMs: number;
  server: ReturnType<typeof Bun.serve> | null;
  timer: TimerHandle | null;
  callbackHandled: boolean;
  browserFailed: boolean;
  opening: boolean;
  waiters: number;
  settled: boolean;
  outcome: SettledOutcome | null;
  delivered: boolean;
  resolveOutcome: (outcome: SettledOutcome) => void;
  outcomePromise: Promise<SettledOutcome>;
}

function abortWait(signal: AbortSignal | undefined): {
  promise: Promise<void>;
  cleanup: () => void;
} {
  if (!signal) return { promise: new Promise<void>(() => {}), cleanup: () => {} };
  let onAbort: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    onAbort = resolve;
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  return { promise, cleanup: () => signal.removeEventListener("abort", onAbort) };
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
 * exchange and outcome delivery. The browser is opened at the local /start
 * page, which redirects to Warcraft Logs, so the server knows when the tab
 * exists. /start requires the attempt's unguessable key (the URL given to
 * the opener carries it as ?k=…): a missing or wrong key gets a bare 404
 * with no redirect target and does not count as the tab having loaded, so
 * reaching the loopback port alone never reveals the authorization URL or
 * its state; the key itself never appears in results, pages or logs. A
 * login() call waits up to 15s for /start to be requested, then up to 5s
 * for the redirect outcome (an outcome at any point, including a redirect
 * from manually opening authorization_url, returns at once), then returns
 * "pending"; the attempt stays open for 5 minutes. A timeout that fires
 * while a redirect is already being handled does not return "pending":
 * the call waits for the exchange outcome instead (the exchange carries
 * its own 15s timeout), while cancellation still ends the wait. A later call
 * made while nobody is waiting reopens the browser at /start (a signed-out user
 * lands on the Warcraft Logs home page, which drops the first tab) and waits
 * for a fresh /start request; a call made while another is opening or
 * waiting, while a redirect is being handled, or while a settled outcome
 * awaits delivery joins/collects instead of opening a second tab. Aborting
 * the call's signal stops it waiting and stops it counting as a waiter, but
 * the attempt itself stays open. The token is held in memory only (via
 * setUserToken on the sink) and never logged or returned. Listener and
 * timers are unref'd/cleared so they never keep the server process alive
 * after the MCP client disconnects.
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

  /** Local start page the browser is opened at; while an attempt is open, its keyed URL. */
  startUri(): string {
    return (
      this.current?.startUrl ?? `http://127.0.0.1:${this.listenerPort ?? this.port}${START_PATH}`
    );
  }

  async login(optionsOrSignal: LoginOptions | AbortSignal = {}): Promise<LoginResult> {
    const signal =
      optionsOrSignal instanceof AbortSignal ? optionsOrSignal : optionsOrSignal.signal;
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
    // True while this call owns the `opening` flag: set by starting an
    // attempt here or by reopening below, and cleared only in the same
    // synchronous stretch that registers this call as a waiter (or returns
    // early). Clearing `opening` inside startAttempt/reopenBrowser would
    // leave an observable idle gap between the opener finishing and this
    // call resuming, during which a concurrent call could reopen a second
    // tab; keeping the flag raised across that gap closes it.
    let openedHere = false;
    if (!attempt) {
      attempt = await this.startAttempt();
      startedHere = true;
      openedHere = true;
    }

    if (attempt.settled && !attempt.delivered) {
      const outcome = attempt.outcome ?? { kind: "expired" as const };
      attempt.opening = false;
      this.markDelivered(attempt);
      return this.outcomeResult(attempt, outcome);
    }

    // A call after a "pending" result, with nobody waiting on the open
    // attempt, reopens the browser at the same URL/state and then waits as
    // usual. Calls arriving while another call is opening or waiting, while
    // a redirect is being handled, or while a settled outcome awaits
    // delivery never open a second tab. The check and the `opening` flag in
    // reopenBrowser are set synchronously before any await, so a concurrent
    // call can only observe `opening` (or `waiters`) already raised.
    if (!startedHere && this.shouldReopen(attempt)) {
      await this.reopenBrowser(attempt);
      openedHere = true;
      if (attempt.settled && !attempt.delivered) {
        const outcome = attempt.outcome ?? { kind: "expired" as const };
        attempt.opening = false;
        this.markDelivered(attempt);
        return this.outcomeResult(attempt, outcome);
      }
    }

    // Only the call that started the attempt returns at once when the browser
    // could not be opened. A failed reopen deliberately does not return
    // early: this call falls through and waits, and its pending note reports
    // that the browser could not be opened (attempt.browserFailed).
    if (startedHere && attempt.browserFailed) {
      attempt.opening = false;
      return this.pendingResult(attempt);
    }

    if (openedHere) {
      attempt.opening = false;
    }
    return this.waitForAttempt(attempt, signal);
  }

  private async waitForAttempt(attempt: Attempt, signal?: AbortSignal): Promise<LoginResult> {
    attempt.waiters += 1;
    const aborted = abortWait(signal);
    try {
      // Phase 1: wait for the browser to load /start (15s). A redirect that
      // arrives without /start (authorization_url opened by hand) still wins
      // here via the outcome promise. A call joining after the tab already
      // loaded the current /start generation skips straight to phase 2.
      if (!attempt.startRequested && !attempt.callbackHandled) {
        const first = await Promise.race([
          attempt.outcomePromise.then((outcome) => ({ kind: "outcome" as const, outcome })),
          attempt.startPromise.then(() => ({ kind: "started" as const })),
          this.sleepFn(LOGIN_START_WAIT_MS).then(() => ({ kind: "start-timeout" as const })),
          aborted.promise.then(() => ({ kind: "cancelled" as const })),
        ]);
        if (first.kind === "outcome") return this.finishOutcome(attempt, first.outcome);
        if (first.kind === "cancelled") {
          return this.pendingResult(attempt, {
            tabNeverLoaded: !attempt.startRequested && !attempt.callbackHandled,
          });
        }
        if (first.kind === "start-timeout") {
          // A redirect that already arrived owns the outcome: finish the
          // exchange (its own timeout bounds it) instead of "pending".
          if (attempt.callbackHandled) {
            // `await` (not a bare return) so the finally cleanup does not
            // remove the abort listener while the helper is still waiting.
            return await this.waitForOutcome(attempt, aborted);
          }
          return this.pendingResult(attempt, { tabNeverLoaded: true });
        }
      }
      // Phase 2: the tab exists (or a redirect is being handled); wait 5s.
      const second = await Promise.race([
        attempt.outcomePromise.then((outcome) => ({ kind: "outcome" as const, outcome })),
        this.sleepFn(LOGIN_REDIRECT_WAIT_MS).then(() => ({ kind: "redirect-timeout" as const })),
        aborted.promise.then(() => ({ kind: "cancelled" as const })),
      ]);
      if (second.kind === "outcome") return this.finishOutcome(attempt, second.outcome);
      // The redirect already arrived and its exchange is still running:
      // wait for that outcome (bounded by the exchange timeout) rather
      // than reporting "pending". Cancellation still ends this wait.
      if (second.kind === "redirect-timeout" && attempt.callbackHandled) {
        // `await` so the finally cleanup cannot remove the abort listener
        // from underneath the helper's wait.
        return await this.waitForOutcome(attempt, aborted);
      }
      return this.pendingResult(attempt, {
        tabNeverLoaded: !attempt.startRequested && !attempt.callbackHandled,
      });
    } finally {
      attempt.waiters -= 1;
      aborted.cleanup();
    }
  }

  /**
   * Waits for an in-flight exchange to settle — no phase timer, because the
   * exchange itself times out after 15s. Cancellation still ends the wait
   * with "pending"; the exchange outcome is collected by a later call.
   */
  private async waitForOutcome(
    attempt: Attempt,
    aborted: ReturnType<typeof abortWait>,
  ): Promise<LoginResult> {
    const result = await Promise.race([
      attempt.outcomePromise.then((outcome) => ({ kind: "outcome" as const, outcome })),
      aborted.promise.then(() => ({ kind: "cancelled" as const })),
    ]);
    if (result.kind === "outcome") return this.finishOutcome(attempt, result.outcome);
    return this.pendingResult(attempt, {
      tabNeverLoaded: !attempt.startRequested && !attempt.callbackHandled,
    });
  }

  private finishOutcome(attempt: Attempt, outcome: SettledOutcome): LoginResult {
    if (!attempt.delivered) {
      this.markDelivered(attempt);
    }
    return this.outcomeResult(attempt, outcome);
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
    const startKey = randomBytes(32).toString("hex");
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
        fetch: (req) => this.handleRequest(req),
      });
    } catch {
      throw loginFailed(
        `Browser login could not start because port ${this.port} is already in use or unavailable on 127.0.0.1. Close the program using port ${this.port} and try wclf_login again.`,
      );
    }
    server.unref?.();

    const startedAtMs = this.now();
    const startUrl = `http://127.0.0.1:${server.port ?? this.port}${START_PATH}?k=${startKey}`;
    let resolveStart: () => void = () => {};
    const startPromise = new Promise<void>((resolve) => {
      resolveStart = resolve;
    });
    let resolveOutcome: (outcome: SettledOutcome) => void = () => {};
    const outcomePromise = new Promise<SettledOutcome>((resolve) => {
      resolveOutcome = resolve;
    });
    const attempt: Attempt = {
      state,
      startKey,
      authorizationUrl,
      startUrl,
      startRequested: false,
      startPromise,
      resolveStart,
      startedAtMs,
      expiresAtMs: startedAtMs + LOGIN_ATTEMPT_TTL_MS,
      server,
      timer: null,
      callbackHandled: false,
      browserFailed: false,
      opening: true,
      waiters: 0,
      settled: false,
      outcome: null,
      delivered: false,
      resolveOutcome,
      outcomePromise,
    };
    this.current = attempt;
    attempt.timer = this.setTimerFn(() => this.expire(attempt), LOGIN_ATTEMPT_TTL_MS);

    try {
      await this.openBrowser(startUrl);
    } catch {
      attempt.browserFailed = true;
    }
    // `opening` intentionally stays raised: login() clears it only when it
    // registers itself as a waiter (or returns early), leaving no idle gap.
    return attempt;
  }

  private shouldReopen(attempt: Attempt): boolean {
    return (
      !attempt.settled && !attempt.callbackHandled && !attempt.opening && attempt.waiters === 0
    );
  }

  private resetStartWait(attempt: Attempt): void {
    attempt.startRequested = false;
    attempt.startPromise = new Promise<void>((resolve) => {
      attempt.resolveStart = resolve;
    });
  }

  private async reopenBrowser(attempt: Attempt): Promise<void> {
    attempt.opening = true;
    attempt.browserFailed = false;
    // A reopen needs a fresh /start request before phase 2 applies again.
    this.resetStartWait(attempt);
    try {
      await this.openBrowser(attempt.startUrl);
    } catch {
      attempt.browserFailed = true;
    }
    // `opening` stays raised until login() registers this call as a waiter.
  }

  private notFoundResponse(): Response {
    return new Response("Not found.\n", {
      status: 404,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  }

  private alreadyFinishedResponse(): Response {
    return pageResponse(
      409,
      completionPage(
        "Login already finished",
        "This login attempt has already finished. Please return to your assistant.",
      ),
    );
  }

  private signalStart(attempt: Attempt): void {
    if (attempt.startRequested) return;
    attempt.startRequested = true;
    attempt.resolveStart();
  }

  private handleStart(attempt: Attempt | null, url: URL): Response {
    if (!attempt) {
      return this.notFoundResponse();
    }
    // Only the keyed start URL handed to the opener counts as the tab
    // having loaded or reveals the authorization target; anything else
    // that can reach this port gets a bare 404.
    if (url.searchParams.get("k") !== attempt.startKey) {
      return this.notFoundResponse();
    }
    if (attempt.settled) {
      return this.alreadyFinishedResponse();
    }
    this.signalStart(attempt);
    // Fixed target only: nothing is taken from the /start request itself.
    return new Response(null, {
      status: 302,
      headers: {
        Location: attempt.authorizationUrl,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  private async handleRequest(req: Request): Promise<Response> {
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

    if (url.pathname === START_PATH) {
      return this.handleStart(attempt, url);
    }
    if (url.pathname !== CALLBACK_PATH) {
      return this.notFoundResponse();
    }
    return this.handleCallback(attempt, url);
  }

  private async handleCallback(attempt: Attempt | null, url: URL): Promise<Response> {
    if (!attempt || attempt.settled) {
      return this.alreadyFinishedResponse();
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
    options: { expired?: boolean; tabNeverLoaded?: boolean } = {},
  ): LoginResult {
    const note = options.expired
      ? "This login attempt expired after 5 minutes without a browser response, so its authorization_url is no longer valid. Call wclf_login again to start a new login."
      : attempt.browserFailed
        ? `The browser could not be opened automatically. Ask the user to open authorization_url, sign in and authorize there, and wait for their answer before calling wclf_login again, because each later call opens a new tab. Landing on the Warcraft Logs home page after signing in is expected, and calling wclf_login again then finishes the login. If the browser shows an error page, the redirect URI ${this.redirectUri()} must be registered on the Warcraft Logs API client.`
        : options.tabNeverLoaded
          ? `The browser tab does not seem to have opened. Ask the user to open authorization_url themselves, sign in and authorize there, and wait for their answer before calling wclf_login again, because each later call opens a new tab. Landing on the Warcraft Logs home page after signing in is expected, and calling wclf_login again then finishes the login. If the browser shows an error page, the redirect URI ${this.redirectUri()} must be registered on the Warcraft Logs API client at https://forever.warcraftlogs.com/api/clients/.`
          : `Ask the user to sign in and authorize in the browser. The tab probably is still waiting for them to sign in and authorize, so wait for their answer before calling wclf_login again, because each later call opens a new tab. Landing on the Warcraft Logs home page after signing in is expected, and calling wclf_login again then finishes the login. If the browser shows an error page, the redirect URI ${this.redirectUri()} must be registered on the Warcraft Logs API client at https://forever.warcraftlogs.com/api/clients/.`;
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
