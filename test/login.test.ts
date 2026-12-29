import { describe, expect, test } from "bun:test";
import { FOREVER_HOST } from "../src/config.ts";
import { WclfError } from "../src/errors.ts";
import {
  type BrowserOpener,
  browserCommand,
  createBrowserOpener,
  LOGIN_ATTEMPT_TTL_MS,
  LOGIN_REDIRECT_WAIT_MS,
  LOGIN_START_WAIT_MS,
  LoginManager,
  type TimerHandle,
  type UserTokenSink,
} from "../src/login.ts";

const CLIENT_SECRET = "LOGIN_CLIENT_SECRET_VALUE";
const CODE = "AUTH_CODE_SECRET_VALUE";
const NEW_TOKEN = "LOGIN_NEW_TOKEN_VALUE";
const REFRESH_TOKEN = "REFRESH_TOKEN_SHOULD_BE_IGNORED";
const OLD_TOKEN = "CONFIGURED_OLD_TOKEN";
const NOW_START = 1_700_000_000_000;
const SECRET_VALUES = [CODE, NEW_TOKEN, REFRESH_TOKEN, CLIENT_SECRET];

interface TimerRec {
  fn: () => void;
  ms: number;
  cleared: boolean;
}

interface SinkCall {
  token: string;
  expiresAt: string | null;
}

function expectNoSecrets(text: string): void {
  for (const secret of SECRET_VALUES) {
    expect(text).not.toContain(secret);
  }
}

async function waitFor(cond: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    if (cond()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function stateOf(authorizationUrl: string): string {
  const state = new URL(authorizationUrl).searchParams.get("state");
  if (!state) throw new Error("authorization URL has no state");
  return state;
}

function startKeyOf(startUrl: string): string {
  const key = new URL(startUrl).searchParams.get("k");
  if (!key) throw new Error("start URL has no key");
  return key;
}

async function errorOf(promise: Promise<unknown>): Promise<WclfError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof WclfError) return err;
    throw err;
  }
  throw new Error("expected promise to reject");
}

function makeHarness(
  opts: {
    exchange?: (call: { url: string; init?: RequestInit }) => Promise<Response> | Response;
    opener?: BrowserOpener;
    sleepMode?: "immediate" | "never";
    sleepImpl?: (ms: number, callIndex: number) => Promise<void> | void;
    initialToken?: string;
    port?: number;
    simulateBrowserLoad?: boolean;
  } = {},
) {
  const logs: string[] = [];
  const openedUrls: string[] = [];
  const authorizationUrls: string[] = [];
  const exchangeCalls: Array<{ url: string; auth: string; body: string }> = [];
  const sleepCalls: number[] = [];
  const timers: TimerRec[] = [];
  const nowRef = { value: NOW_START };
  const sinkCalls: SinkCall[] = [];
  const sinkState: { token: string | undefined } = { token: opts.initialToken };
  const sink: UserTokenSink = {
    setUserToken(token, expiresAt) {
      sinkCalls.push({ token, expiresAt });
      sinkState.token = token;
    },
  };
  const config = {
    clientId: "test-client-id",
    clientSecret: CLIENT_SECRET,
    userToken: opts.initialToken,
    baseUrl: FOREVER_HOST,
    oauthUrl: `${FOREVER_HOST}/oauth/token`,
  };
  const manager = new LoginManager({
    config,
    onToken: sink,
    port: opts.port ?? 0,
    now: () => nowRef.value,
    sleep: async (ms) => {
      sleepCalls.push(ms);
      if (opts.sleepImpl) {
        await opts.sleepImpl(ms, sleepCalls.length - 1);
        return;
      }
      if (opts.sleepMode !== "immediate") {
        await new Promise<void>(() => {});
      }
    },
    fetchImpl: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = typeof init?.body === "string" ? init.body : "";
      exchangeCalls.push({ url, auth: headers.Authorization ?? "", body });
      if (opts.exchange) return opts.exchange({ url, init });
      return new Response(
        JSON.stringify({
          access_token: NEW_TOKEN,
          expires_in: 3600,
          refresh_token: REFRESH_TOKEN,
          token_type: "Bearer",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    openBrowser:
      opts.opener ??
      (async (url) => {
        // Simulate a real browser: load the local /start page (without
        // following the redirect to Warcraft Logs) and record where it
        // points, before recording the opened URL so tests waiting for
        // openedUrls can rely on authorizationUrls being populated.
        if (opts.simulateBrowserLoad !== false) {
          const res = await fetch(url, { redirect: "manual" });
          authorizationUrls.push(res.headers.get("location") ?? "");
          await res.body?.cancel();
        }
        openedUrls.push(url);
      }),
    setTimer: (fn, ms) => {
      const rec: TimerRec = { fn, ms, cleared: false };
      timers.push(rec);
      return rec as unknown as TimerHandle;
    },
    clearTimer: (handle) => {
      const rec = timers.find((t) => (t as unknown) === (handle as unknown));
      if (rec) rec.cleared = true;
    },
    log: (line) => logs.push(line),
  });

  async function callback(query: string): Promise<Response> {
    const port = manager.listenerPort;
    if (port === null) throw new Error("login listener is not open");
    return fetch(`http://127.0.0.1:${port}/callback?${query}`);
  }

  async function startPage(suffix = ""): Promise<Response> {
    // Default to the keyed start URL given to the opener (manager.startUri()
    // while the attempt is open); a "?..." suffix is appended as extra params.
    const key = new URL(manager.startUri()).searchParams.get("k");
    if (!key) throw new Error("open start URL has no key");
    let path = `/start?k=${key}`;
    if (suffix.startsWith("?")) path += `&${suffix.slice(1)}`;
    else if (suffix.startsWith("&")) path += suffix;
    else if (suffix) path += suffix;
    return startPageRaw(path);
  }

  async function startPageRaw(path: string): Promise<Response> {
    const port = manager.listenerPort;
    if (port === null) throw new Error("login listener is not open");
    return fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual" });
  }

  async function expectPortClosed(port: number): Promise<void> {
    await expect(fetch(`http://127.0.0.1:${port}/callback?state=x`)).rejects.toThrow();
  }

  return {
    manager,
    config,
    logs,
    openedUrls,
    authorizationUrls,
    exchangeCalls,
    sleepCalls,
    timers,
    nowRef,
    sinkCalls,
    sinkState,
    callback,
    startPage,
    startPageRaw,
    expectPortClosed,
  };
}

describe("browser opener commands", () => {
  const url = "https://forever.warcraftlogs.com/oauth/authorize?client_id=x&state=abc%26def";

  test("each OS gets the URL as one argument without a shell", () => {
    expect(browserCommand("win32", url)).toEqual({
      command: "rundll32",
      args: ["url.dll,FileProtocolHandler", url],
    });
    expect(browserCommand("darwin", url)).toEqual({ command: "open", args: [url] });
    expect(browserCommand("linux", url)).toEqual({ command: "xdg-open", args: [url] });
    expect(browserCommand("freebsd", url)).toEqual({ command: "xdg-open", args: [url] });
  });

  test("createBrowserOpener passes exactly one URL argument containing & intact, stdio ignored", () => {
    const calls: Array<{ command: string; args: string[]; options: unknown }> = [];
    const spawnImpl = (command: string, args: string[], options: unknown) =>
      calls.push({ command, args, options });
    const opener = createBrowserOpener({ platform: "win32", spawnImpl });
    opener(url);
    expect(calls).toEqual([
      {
        command: "rundll32",
        args: ["url.dll,FileProtocolHandler", url],
        options: { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
      },
    ]);
    const mac = createBrowserOpener({ platform: "darwin", spawnImpl });
    mac(url);
    expect(calls[1]).toEqual({
      command: "open",
      args: [url],
      options: { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    });
  });

  test("default manager redirect URI uses port 8765", () => {
    const config = {
      clientId: "cid",
      clientSecret: "sec",
      userToken: undefined,
      baseUrl: FOREVER_HOST,
      oauthUrl: `${FOREVER_HOST}/oauth/token`,
    };
    const manager = new LoginManager({
      config,
      onToken: { setUserToken: () => {} },
      openBrowser: () => {},
    });
    expect(manager.redirectUri()).toBe("http://127.0.0.1:8765/callback");
    expect(manager.pending).toBe(false);
  });
});

describe("LoginManager flow", () => {
  test("successful login: exchange, token swap, page headers, listener closes, no secrets anywhere", async () => {
    const h = makeHarness({ initialToken: OLD_TOKEN });
    try {
      const pending = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const port = h.manager.listenerPort;
      if (port === null) throw new Error("listener port missing");
      // The opener opens the keyed local /start page, which redirects to Warcraft Logs.
      const startKey = startKeyOf(h.openedUrls[0] as string);
      expect(startKey).toMatch(/^[0-9a-f]{64}$/);
      expect(h.openedUrls[0]).toBe(`http://127.0.0.1:${port}/start?k=${startKey}`);
      const authUrl = new URL(h.authorizationUrls[0] as string);
      expect(authUrl.origin + authUrl.pathname).toBe(
        "https://forever.warcraftlogs.com/oauth/authorize",
      );
      expect(authUrl.searchParams.get("client_id")).toBe("test-client-id");
      expect(authUrl.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:0/callback");
      expect(authUrl.searchParams.get("response_type")).toBe("code");
      expect(authUrl.searchParams.get("state")).toMatch(/^[0-9a-f]{64}$/);
      expect(h.authorizationUrls[0]).not.toContain(startKey);
      expect(h.manager.pending).toBe(true);

      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toContain("no-store");
      expect(page.headers.get("referrer-policy")).toBe("no-referrer");
      const pageText = await page.text();
      expect(pageText).toContain("Login successful");
      expect(pageText).toContain("close this tab");
      expect(pageText).toContain("window.close()");
      expect(pageText).not.toContain(startKey);
      expectNoSecrets(pageText);

      const result = await pending;
      const expectedExpiry = new Date(NOW_START + 3600_000).toISOString();
      expect(result).toEqual({ status: "authenticated", expires_at: expectedExpiry });
      expectNoSecrets(JSON.stringify(result));
      expect(h.sinkCalls).toEqual([{ token: NEW_TOKEN, expiresAt: expectedExpiry }]);
      expect(h.sinkState.token).toBe(NEW_TOKEN);

      expect(h.exchangeCalls).toHaveLength(1);
      const call = h.exchangeCalls[0] as (typeof h.exchangeCalls)[number];
      expect(call.url).toBe(`${FOREVER_HOST}/oauth/token`);
      expect(call.auth).toBe(
        `Basic ${Buffer.from(`test-client-id:${CLIENT_SECRET}`).toString("base64")}`,
      );
      const form = new URLSearchParams(call.body);
      expect(form.get("grant_type")).toBe("authorization_code");
      expect(form.get("code")).toBe(CODE);
      expect(form.get("redirect_uri")).toBe("http://127.0.0.1:0/callback");

      expect(h.manager.pending).toBe(false);
      expect(h.manager.listenerPort).toBeNull();
      await h.expectPortClosed(port);

      expect(h.logs).toHaveLength(1);
      expectNoSecrets(h.logs.join("\n"));
      const parsed = JSON.parse(h.logs[0] as string) as Record<string, unknown>;
      expect(parsed.tool).toBe("wclf_login");
      expect(parsed.status).toBe(200);
      expect(h.logs.join("\n")).not.toContain(startKey);
      expect(JSON.stringify(result)).not.toContain(startKey);
    } finally {
      h.manager.dispose();
    }
  });

  test("wrong state is ignored (no exchange, attempt stays open), then correct state succeeds", async () => {
    const h = makeHarness({ initialToken: OLD_TOKEN });
    try {
      const pending = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const goodState = stateOf(h.authorizationUrls[0] as string);

      const bad = await h.callback(`code=${CODE}&state=wrong-state-value`);
      expect(bad.status).toBe(400);
      const badText = await bad.text();
      expect(badText).not.toContain("wrong-state-value");
      expectNoSecrets(badText);
      expect(h.exchangeCalls).toHaveLength(0);
      expect(h.manager.pending).toBe(true);
      expect(h.sinkState.token).toBe(OLD_TOKEN);

      const missing = await h.callback(`code=${CODE}`);
      expect(missing.status).toBe(400);
      await missing.text();
      expect(h.exchangeCalls).toHaveLength(0);
      expect(h.manager.pending).toBe(true);

      const good = await h.callback(`code=${CODE}&state=${goodState}`);
      expect(good.status).toBe(200);
      await good.text();
      await expect(pending).resolves.toMatchObject({ status: "authenticated" });
      expect(h.sinkState.token).toBe(NEW_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("denied login returns login_failed saying access was not granted and keeps the old token", async () => {
    const h = makeHarness({ initialToken: OLD_TOKEN });
    try {
      const pending = h.manager.login();
      const errPromise = errorOf(pending);
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const port = h.manager.listenerPort;
      if (port === null) throw new Error("listener port missing");

      const page = await h.callback(
        `error=access_denied&error_description=denied%20by%20user&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(400);
      const pageText = await page.text();
      expect(pageText).toContain("Login failed");
      expect(pageText).not.toContain("access_denied");
      expect(pageText).not.toContain("denied by user");
      expectNoSecrets(pageText);

      const err = await errPromise;
      expect(err.code).toBe("login_failed");
      expect(err.message).toContain("access was not granted");
      expectNoSecrets(err.message);
      expect(h.sinkCalls).toHaveLength(0);
      expect(h.sinkState.token).toBe(OLD_TOKEN);
      expect(h.exchangeCalls).toHaveLength(0);
      await h.expectPortClosed(port);
      expectNoSecrets(h.logs.join("\n"));
    } finally {
      h.manager.dispose();
    }
  });

  test("rejected exchange returns login_failed, keeps old token, leaks no code or secret", async () => {
    const h = makeHarness({
      initialToken: OLD_TOKEN,
      exchange: () => new Response("bad code", { status: 400 }),
    });
    try {
      const pending = h.manager.login();
      const errPromise = errorOf(pending);
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const port = h.manager.listenerPort;
      if (port === null) throw new Error("listener port missing");

      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(400);
      expectNoSecrets(await page.text());

      const err = await errPromise;
      expect(err.code).toBe("login_failed");
      expect(err.message).toContain("rejected");
      expect(err.message).toContain("400");
      expectNoSecrets(err.message);
      expect(h.sinkCalls).toHaveLength(0);
      expect(h.sinkState.token).toBe(OLD_TOKEN);
      await h.expectPortClosed(port);
      expectNoSecrets(h.logs.join("\n"));
    } finally {
      h.manager.dispose();
    }
  });

  test("exchange without an access token fails with login_failed and keeps the old token", async () => {
    const h = makeHarness({
      initialToken: OLD_TOKEN,
      exchange: () =>
        new Response(JSON.stringify({ token_type: "Bearer" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    try {
      const pending = h.manager.login();
      const errPromise = errorOf(pending);
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(400);
      await page.text();
      const err = await errPromise;
      expect(err.code).toBe("login_failed");
      expect(err.message).toContain("did not return an access token");
      expect(h.sinkState.token).toBe(OLD_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("rate-limited exchange (429) returns login_failed naming the retry delay", async () => {
    const h = makeHarness({
      initialToken: OLD_TOKEN,
      exchange: () =>
        new Response(
          JSON.stringify({ status: 429, error: "Too many requests from this IP address." }),
          {
            status: 429,
            headers: { "Retry-After": "600", "Content-Type": "application/json" },
          },
        ),
    });
    try {
      const pending = h.manager.login();
      const errPromise = errorOf(pending);
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(400);
      await page.text();
      const err = await errPromise;
      expect(err.code).toBe("login_failed");
      expect(err.message).toContain("rate limit");
      expect(err.message).toContain("600");
      expectNoSecrets(err.message);
      expect(h.sinkState.token).toBe(OLD_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("exchange network failure returns login_failed without leaking the thrown error text", async () => {
    const h = makeHarness({
      initialToken: OLD_TOKEN,
      exchange: () => {
        throw new Error(`ECONNREFUSED ${CODE} ${CLIENT_SECRET}`);
      },
    });
    try {
      const pending = h.manager.login();
      const errPromise = errorOf(pending);
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(400);
      await page.text();
      const err = await errPromise;
      expect(err.code).toBe("login_failed");
      expectNoSecrets(err.message);
      expect(h.sinkState.token).toBe(OLD_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("tab loaded but no redirect: pending after the 5s phase with authorization_url and redirect note", async () => {
    const h = makeHarness({ sleepMode: "immediate" });
    try {
      const result = await h.manager.login();
      // The simulated browser loaded /start, so only the 5s redirect phase elapsed.
      expect(h.sleepCalls).toEqual([LOGIN_REDIRECT_WAIT_MS]);
      expect(result.status).toBe("pending");
      if (result.status !== "pending") throw new Error("expected pending");
      expect(new URL(result.authorization_url).searchParams.get("response_type")).toBe("code");
      expect(result.note).toContain(h.manager.redirectUri());
      expect(result.note).toContain("registered");
      expect(result.note).toContain("wclf_login again");
      expect(result.note).toContain("sign in and authorize");
      expect(result.note).toContain("wait for their answer before calling wclf_login again");
      expect(result.note).toContain("each later call opens a new tab");
      expect(result.note).toContain("home page after signing in is expected");
      expect(result.note).toContain("calling wclf_login again then finishes");
      expect(h.manager.pending).toBe(true);
      expectNoSecrets(JSON.stringify(result));
    } finally {
      h.manager.dispose();
    }
  });

  test("failed browser opener yields pending with the authorization URL and keeps the attempt open", async () => {
    const h = makeHarness({
      sleepMode: "immediate",
      opener: () => {
        throw new Error("spawn ENOENT xdg-open");
      },
    });
    try {
      const result = await h.manager.login();
      expect(result.status).toBe("pending");
      if (result.status !== "pending") throw new Error("expected pending");
      expect(result.authorization_url).toContain("/oauth/authorize?");
      expect(result.note).toContain("could not be opened");
      expect(result.note).toContain("sign in and authorize");
      expect(result.note).toContain("wait for their answer before calling wclf_login again");
      expect(result.note).toContain("each later call opens a new tab");
      expect(result.note).toContain("home page after signing in is expected");
      expect(h.manager.pending).toBe(true);
      const port = h.manager.listenerPort;
      if (port === null) throw new Error("listener port missing");
      h.manager.dispose();
      await h.expectPortClosed(port);
    } finally {
      h.manager.dispose();
    }
  });

  test("after a failed browser open only the starting call returns at once; a later call reopens, fails again, but still waits", async () => {
    const openerCalls: string[] = [];
    const h = makeHarness({
      opener: (url) => {
        openerCalls.push(url);
        throw new Error("spawn ENOENT xdg-open");
      },
    });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      if (first.status !== "pending") throw new Error("expected pending");
      expect(h.sleepCalls).toEqual([]);
      expect(openerCalls).toHaveLength(1);
      const state = stateOf(first.authorization_url);

      let secondSettled = false;
      const second = h.manager.login().then((result) => {
        secondSettled = true;
        return result;
      });
      await waitFor(() => h.sleepCalls.length === 1, "reopening call waiting");
      expect(openerCalls).toHaveLength(2);
      expect(openerCalls[1]).toBe(openerCalls[0]);
      expect(openerCalls[0]).toContain("/start");
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS]);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(secondSettled).toBe(false);

      const page = await h.callback(`code=${CODE}&state=${state}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      expect(secondSettled).toBe(true);
      expect(h.sinkState.token).toBe(NEW_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("a failed reopen that times out still waited and its pending note reports the failed open", async () => {
    const openerCalls: string[] = [];
    const h = makeHarness({
      sleepMode: "immediate",
      opener: (url) => {
        openerCalls.push(url);
        throw new Error("spawn ENOENT xdg-open");
      },
    });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      if (first.status !== "pending") throw new Error("expected first pending");
      expect(h.sleepCalls).toEqual([]);

      const second = await h.manager.login();
      expect(second.status).toBe("pending");
      if (second.status !== "pending") throw new Error("expected second pending");
      expect(openerCalls).toHaveLength(2);
      expect(openerCalls[1]).toBe(openerCalls[0]);
      expect(openerCalls[0]).toContain("/start");
      expect(second.authorization_url).toBe(first.authorization_url);
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS]);
      expect(second.note).toContain("could not be opened");
      expect(second.note).toContain("each later call opens a new tab");
      expect(second.note).toContain("home page after signing in is expected");
      expect(h.manager.pending).toBe(true);
    } finally {
      h.manager.dispose();
    }
  });

  test("second call joins the open attempt without a second browser tab", async () => {
    const h = makeHarness();
    try {
      const first = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const second = h.manager.login();
      await waitFor(() => h.sleepCalls.length >= 2, "both calls waiting");
      expect(h.openedUrls).toHaveLength(1);
      // The tab already loaded /start, so the joining call waits only the 5s phase.
      expect(h.sleepCalls).toEqual([LOGIN_REDIRECT_WAIT_MS, LOGIN_REDIRECT_WAIT_MS]);

      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(200);
      await page.text();
      await expect(first).resolves.toMatchObject({ status: "authenticated" });
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      expect(h.openedUrls).toHaveLength(1);
    } finally {
      h.manager.dispose();
    }
  });

  test("later call after pending reopens /start and waits for a fresh tab load", async () => {
    const h = makeHarness({
      sleepImpl: async (_ms, idx) => {
        if (idx > 0) await new Promise<void>(() => {});
      },
    });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      if (first.status !== "pending") throw new Error("expected pending");
      expect(h.openedUrls).toHaveLength(1);

      let secondSettled = false;
      const second = h.manager.login().then((result) => {
        secondSettled = true;
        return result;
      });
      await waitFor(
        () => h.openedUrls.length === 2 && h.sleepCalls.length === 2,
        "reopen and wait",
      );
      expect(h.openedUrls[1]).toBe(h.openedUrls[0]);
      expect(stateOf(h.authorizationUrls[1] as string)).toBe(
        stateOf(h.authorizationUrls[0] as string),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(secondSettled).toBe(false);

      const page = await h.callback(`code=${CODE}&state=${stateOf(first.authorization_url)}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      expect(h.openedUrls).toHaveLength(2);
      expect(h.sinkState.token).toBe(NEW_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("concurrent call during the first browser open does not open a second tab", async () => {
    const openerCalls: string[] = [];
    const gate: { release: (() => void) | null } = { release: null };
    const h = makeHarness({
      opener: async (url) => {
        openerCalls.push(url);
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
      },
    });
    try {
      const first = h.manager.login();
      await waitFor(() => openerCalls.length === 1, "first browser open");
      const second = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 1, "second joined during open");
      expect(openerCalls).toHaveLength(1);

      if (gate.release === null) throw new Error("browser opener never ran");
      gate.release();
      await waitFor(() => h.sleepCalls.length === 2, "first waiting after open");
      expect(openerCalls).toHaveLength(1);
      expect(openerCalls[0]).toContain("/start");

      const startRes = await h.startPage();
      const page = await h.callback(
        `code=${CODE}&state=${stateOf(startRes.headers.get("location") ?? "")}`,
      );
      expect(page.status).toBe(200);
      await page.text();
      await expect(first).resolves.toMatchObject({ status: "authenticated" });
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      expect(openerCalls).toHaveLength(1);
    } finally {
      h.manager.dispose();
    }
  });

  test("concurrent call during a reopen does not open another tab", async () => {
    const openerCalls: string[] = [];
    const gate: { release: (() => void) | null } = { release: null };
    const h = makeHarness({
      sleepImpl: async (_ms, idx) => {
        if (idx > 0) await new Promise<void>(() => {});
      },
      opener: async (url) => {
        openerCalls.push(url);
        if (openerCalls.length === 2) {
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        }
      },
    });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      expect(openerCalls).toHaveLength(1);

      const second = h.manager.login();
      await waitFor(() => openerCalls.length === 2, "reopen");
      const third = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 2, "third joined during reopen");
      expect(openerCalls).toHaveLength(2);
      expect(openerCalls[1]).toBe(openerCalls[0]);

      if (gate.release === null) throw new Error("reopen never ran");
      gate.release();
      await waitFor(() => h.sleepCalls.length === 3, "reopening call waiting");
      expect(openerCalls).toHaveLength(2);

      const startRes = await h.startPage();
      const page = await h.callback(
        `code=${CODE}&state=${stateOf(startRes.headers.get("location") ?? "")}`,
      );
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      await expect(third).resolves.toMatchObject({ status: "authenticated" });
      expect(openerCalls).toHaveLength(2);
    } finally {
      h.manager.dispose();
    }
  });

  test("call during an in-flight redirect does not reopen even when nobody is waiting", async () => {
    const gate: { release: ((response: Response) => void) | null } = { release: null };
    const h = makeHarness({
      sleepImpl: async (_ms, idx) => {
        if (idx > 0) await new Promise<void>(() => {});
      },
      exchange: () =>
        new Promise<Response>((resolve) => {
          gate.release = resolve;
        }),
    });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      if (first.status !== "pending") throw new Error("expected pending");
      expect(h.openedUrls).toHaveLength(1);

      const callbackPromise = h.callback(`code=${CODE}&state=${stateOf(first.authorization_url)}`);
      await waitFor(() => h.exchangeCalls.length === 1, "exchange started");
      expect(h.manager.pending).toBe(true);

      const second = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 2, "second joined in-flight redirect");
      expect(h.openedUrls).toHaveLength(1);

      if (gate.release === null) throw new Error("exchange never started");
      gate.release(
        new Response(JSON.stringify({ access_token: NEW_TOKEN, expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const page = await callbackPromise;
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      expect(h.openedUrls).toHaveLength(1);
    } finally {
      h.manager.dispose();
    }
  });

  test("outcome that arrived between calls is delivered once, then a fresh attempt starts", async () => {
    const h = makeHarness({ sleepMode: "immediate" });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      const firstState = stateOf(h.authorizationUrls[0] as string);

      const page = await h.callback(`code=${CODE}&state=${firstState}`);
      expect(page.status).toBe(200);
      await page.text();
      expect(h.sinkState.token).toBe(NEW_TOKEN);

      const second = await h.manager.login();
      expect(second).toEqual({
        status: "authenticated",
        expires_at: new Date(NOW_START + 3600_000).toISOString(),
      });
      expect(h.openedUrls).toHaveLength(1);

      const third = await h.manager.login();
      expect(third.status).toBe("pending");
      expect(h.openedUrls).toHaveLength(2);
      expect(stateOf(h.authorizationUrls[1] as string)).not.toBe(firstState);
    } finally {
      h.manager.dispose();
    }
  });

  test("failure that arrived between calls is delivered once as login_failed", async () => {
    const h = makeHarness({ sleepMode: "immediate", initialToken: OLD_TOKEN });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      const page = await h.callback(
        `error=access_denied&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(400);
      await page.text();

      const err = await errorOf(h.manager.login());
      expect(err.code).toBe("login_failed");
      expect(err.message).toContain("access was not granted");
      expect(h.openedUrls).toHaveLength(1);

      const next = await h.manager.login();
      expect(next.status).toBe("pending");
      expect(h.openedUrls).toHaveLength(2);
      expect(h.sinkState.token).toBe(OLD_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("expired attempt is discarded on the next call and replaced with a new state", async () => {
    const h = makeHarness({ sleepMode: "immediate" });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      const firstState = stateOf(h.authorizationUrls[0] as string);
      const firstPort = h.manager.listenerPort;
      if (firstPort === null) throw new Error("listener port missing");

      h.nowRef.value += LOGIN_ATTEMPT_TTL_MS + 1;
      expect(h.manager.pending).toBe(false);

      const second = await h.manager.login();
      expect(second.status).toBe("pending");
      expect(h.openedUrls).toHaveLength(2);
      expect(stateOf(h.authorizationUrls[1] as string)).not.toBe(firstState);
      expect(startKeyOf(h.openedUrls[1] as string)).toMatch(/^[0-9a-f]{64}$/);
      expect(startKeyOf(h.openedUrls[1] as string)).not.toBe(startKeyOf(h.openedUrls[0] as string));
      await h.expectPortClosed(firstPort);
    } finally {
      h.manager.dispose();
    }
  });

  test("expiry timer closes the listener and wakes a waiting call as pending", async () => {
    const h = makeHarness();
    try {
      const pending = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const port = h.manager.listenerPort;
      if (port === null) throw new Error("listener port missing");
      const timer = h.timers[0] as TimerRec;
      expect(timer.ms).toBe(LOGIN_ATTEMPT_TTL_MS);
      expect(timer.cleared).toBe(false);

      timer.fn();
      const woken = await pending;
      expect(woken.status).toBe("pending");
      if (woken.status !== "pending") throw new Error("expected pending");
      expect(woken.note).toContain("expired");
      expect(woken.note).toContain("Call wclf_login again");
      expect(h.logs).toHaveLength(1);
      const parsed = JSON.parse(h.logs[0] as string) as Record<string, unknown>;
      expect(parsed.tool).toBe("wclf_login");
      expect(parsed.status).toBe("login_failed");
      expectNoSecrets(h.logs.join("\n"));
      expect(h.manager.pending).toBe(false);
      expect(h.manager.listenerPort).toBeNull();
      await h.expectPortClosed(port);
    } finally {
      h.manager.dispose();
    }
  });

  test("expiry during an in-flight exchange does not lose the real outcome", async () => {
    const gate: { release: ((response: Response) => void) | null } = { release: null };
    const h = makeHarness({
      initialToken: OLD_TOKEN,
      exchange: () =>
        new Promise<Response>((resolve) => {
          gate.release = resolve;
        }),
    });
    try {
      const pending = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const state = stateOf(h.authorizationUrls[0] as string);
      const callbackPromise = h.callback(`code=${CODE}&state=${state}`);
      await waitFor(() => h.exchangeCalls.length === 1, "exchange started");

      h.nowRef.value += LOGIN_ATTEMPT_TTL_MS + 1;
      (h.timers[0] as TimerRec).fn();
      expect(h.manager.pending).toBe(true);
      expect(h.sinkState.token).toBe(OLD_TOKEN);
      expect(h.logs).toHaveLength(0);

      if (gate.release === null) throw new Error("exchange never started");
      gate.release(
        new Response(JSON.stringify({ access_token: NEW_TOKEN, expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

      const page = await callbackPromise;
      expect(page.status).toBe(200);
      await page.text();
      await expect(pending).resolves.toMatchObject({ status: "authenticated" });
      expect(h.sinkState.token).toBe(NEW_TOKEN);
      expect(h.logs).toHaveLength(1);
    } finally {
      h.manager.dispose();
    }
  });

  test("busy port returns login_failed naming the port and never opens a browser", async () => {
    const blocker = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("taken"),
    });
    const h = makeHarness({ port: blocker.port });
    try {
      const err = await errorOf(h.manager.login());
      expect(err.code).toBe("login_failed");
      expect(err.message).toContain(String(blocker.port));
      expect(h.openedUrls).toHaveLength(0);
      expect(h.manager.pending).toBe(false);
      expect(h.sinkCalls).toHaveLength(0);
    } finally {
      h.manager.dispose();
      blocker.stop(true);
    }
  });

  test("exchange without expires_in reports expires_at null", async () => {
    const h = makeHarness({
      exchange: () =>
        new Response(JSON.stringify({ access_token: NEW_TOKEN, token_type: "Bearer" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    try {
      const pending = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(200);
      await page.text();
      await expect(pending).resolves.toEqual({ status: "authenticated", expires_at: null });
      expect(h.sinkCalls).toEqual([{ token: NEW_TOKEN, expiresAt: null }]);
    } finally {
      h.manager.dispose();
    }
  });

  test("/start redirects 302 to Warcraft Logs with no-store/no-referrer and a fixed target", async () => {
    const h = makeHarness({ simulateBrowserLoad: false });
    try {
      const pending = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      expect(h.openedUrls[0]).toContain("/start");

      const res = await h.startPage("?next=https://evil.example/phish&state=forged");
      expect(res.status).toBe(302);
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      const location = res.headers.get("location") ?? "";
      await res.body?.cancel();
      const authUrl = new URL(location);
      expect(authUrl.origin + authUrl.pathname).toBe(
        "https://forever.warcraftlogs.com/oauth/authorize",
      );
      expect(authUrl.searchParams.get("client_id")).toBe("test-client-id");
      expect(authUrl.searchParams.get("redirect_uri")).toBe(h.manager.redirectUri());
      expect(authUrl.searchParams.get("response_type")).toBe("code");
      expect(authUrl.searchParams.get("state")).toMatch(/^[0-9a-f]{64}$/);
      expect(location).not.toContain("evil.example");
      expect(location).not.toContain("forged");
      expect(location).not.toContain(startKeyOf(h.openedUrls[0] as string));

      const again = await h.startPage();
      expect(again.headers.get("location")).toBe(location);
      await again.body?.cancel();

      const page = await h.callback(`code=${CODE}&state=${stateOf(location)}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(pending).resolves.toMatchObject({ status: "authenticated" });
    } finally {
      h.manager.dispose();
    }
  });

  test("/start with a missing or wrong key reveals nothing and does not count as the tab having loaded", async () => {
    const h = makeHarness({ simulateBrowserLoad: false });
    try {
      let settled = false;
      const pendingLogin = h.manager.login().then((result) => {
        settled = true;
        return result;
      });
      await waitFor(
        () => h.openedUrls.length === 1 && h.sleepCalls.length === 1,
        "waiting for /start",
      );
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS]);
      const startKey = startKeyOf(h.openedUrls[0] as string);
      expect(startKey).toMatch(/^[0-9a-f]{64}$/);

      const missing = await h.startPageRaw("/start");
      expect(missing.status).toBe(404);
      expect(missing.headers.get("location")).toBeNull();
      expect(missing.headers.get("cache-control")).toContain("no-store");
      const missingText = await missing.text();
      expect(missingText).not.toContain("/oauth/authorize");
      expect(missingText).not.toContain(startKey);

      const wrong = await h.startPageRaw("/start?k=wrong-key-value&state=forged");
      expect(wrong.status).toBe(404);
      expect(wrong.headers.get("location")).toBeNull();
      const wrongText = await wrong.text();
      expect(wrongText).not.toContain("/oauth/authorize");
      expect(wrongText).not.toContain("wrong-key-value");
      expect(wrongText).not.toContain("forged");

      // Neither request counted as the tab having loaded: the call is
      // still in the 15s phase and has not entered the 5s phase.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS]);
      expect(settled).toBe(false);
      expect(h.manager.pending).toBe(true);

      const good = await h.startPage();
      expect(good.status).toBe(302);
      const location = good.headers.get("location") ?? "";
      await good.body?.cancel();
      const state = stateOf(location);
      expect(missingText).not.toContain(state);
      expect(wrongText).not.toContain(state);
      expect(location).not.toContain(startKey);
      await waitFor(() => h.sleepCalls.length === 2, "phase 2 after correct /start");
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS, LOGIN_REDIRECT_WAIT_MS]);

      const page = await h.callback(`code=${CODE}&state=${state}`);
      expect(page.status).toBe(200);
      expectNoSecrets(await page.text());
      await expect(pendingLogin).resolves.toMatchObject({ status: "authenticated" });
      expect(settled).toBe(true);
      expectNoSecrets(h.logs.join("\n"));
      expect(h.logs.join("\n")).not.toContain(startKey);
    } finally {
      h.manager.dispose();
    }
  });

  test("slow token exchange after the redirect: the 5s timeout waits for the outcome instead of pending", async () => {
    const gate: { release: ((response: Response) => void) | null } = { release: null };
    const sleepGates: Array<() => void> = [];
    const h = makeHarness({
      sleepImpl: () =>
        new Promise<void>((resolve) => {
          sleepGates.push(resolve);
        }),
      exchange: () =>
        new Promise<Response>((resolve) => {
          gate.release = resolve;
        }),
    });
    try {
      let settled = false;
      const pendingLogin = h.manager.login().then((result) => {
        settled = true;
        return result;
      });
      await waitFor(
        () => h.openedUrls.length === 1 && h.sleepCalls.length === 1,
        "5s phase waiting",
      );
      expect(h.sleepCalls).toEqual([LOGIN_REDIRECT_WAIT_MS]);

      const callbackPromise = h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      await waitFor(() => h.exchangeCalls.length === 1, "exchange started");

      // The 5s phase elapses while the exchange is still running.
      (sleepGates[0] as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      expect(h.sleepCalls).toEqual([LOGIN_REDIRECT_WAIT_MS]);
      expect(h.manager.pending).toBe(true);

      if (gate.release === null) throw new Error("exchange never started");
      gate.release(
        new Response(JSON.stringify({ access_token: NEW_TOKEN, expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const page = await callbackPromise;
      expect(page.status).toBe(200);
      await page.text();
      await expect(pendingLogin).resolves.toMatchObject({ status: "authenticated" });
      expect(settled).toBe(true);
      expect(h.sinkState.token).toBe(NEW_TOKEN);
    } finally {
      h.manager.dispose();
    }
  });

  test("slow token exchange after the redirect: cancelling during the extended wait returns pending", async () => {
    const gate: { release: ((response: Response) => void) | null } = { release: null };
    const sleepGates: Array<() => void> = [];
    const h = makeHarness({
      sleepImpl: () =>
        new Promise<void>((resolve) => {
          sleepGates.push(resolve);
        }),
      exchange: () =>
        new Promise<Response>((resolve) => {
          gate.release = resolve;
        }),
    });
    try {
      const controller = new AbortController();
      let settled = false;
      const pendingLogin = h.manager.login({ signal: controller.signal }).then((result) => {
        settled = true;
        return result;
      });
      await waitFor(
        () => h.openedUrls.length === 1 && h.sleepCalls.length === 1,
        "5s phase waiting",
      );
      const callbackPromise = h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[0] as string)}`,
      );
      await waitFor(() => h.exchangeCalls.length === 1, "exchange started");
      (sleepGates[0] as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);

      controller.abort();
      const cancelled = await pendingLogin;
      expect(cancelled.status).toBe("pending");
      expect(settled).toBe(true);
      expect(h.manager.pending).toBe(true);

      if (gate.release === null) throw new Error("exchange never started");
      gate.release(
        new Response(JSON.stringify({ access_token: NEW_TOKEN, expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const page = await callbackPromise;
      expect(page.status).toBe(200);
      await page.text();
      expect(h.sinkState.token).toBe(NEW_TOKEN);

      const later = await h.manager.login();
      expect(later).toMatchObject({ status: "authenticated" });
      expect(h.openedUrls).toHaveLength(1);
    } finally {
      h.manager.dispose();
    }
  });

  test("slow token exchange after a manual redirect: the 15s timeout waits for the outcome instead of pending", async () => {
    const gate: { release: ((response: Response) => void) | null } = { release: null };
    const sleepGates: Array<() => void> = [];
    const h = makeHarness({
      simulateBrowserLoad: false,
      sleepImpl: () =>
        new Promise<void>((resolve) => {
          sleepGates.push(resolve);
        }),
      exchange: () =>
        new Promise<Response>((resolve) => {
          gate.release = resolve;
        }),
    });
    try {
      const first = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 1, "first waiting for /start");
      (sleepGates[0] as () => void)();
      const firstResult = await first;
      expect(firstResult.status).toBe("pending");
      if (firstResult.status !== "pending") throw new Error("expected pending");

      let settled = false;
      const second = h.manager.login().then((result) => {
        settled = true;
        return result;
      });
      await waitFor(() => h.sleepCalls.length === 2, "second waiting for /start");
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS, LOGIN_START_WAIT_MS]);

      const callbackPromise = h.callback(
        `code=${CODE}&state=${stateOf(firstResult.authorization_url)}`,
      );
      await waitFor(() => h.exchangeCalls.length === 1, "exchange started");
      (sleepGates[1] as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS, LOGIN_START_WAIT_MS]);

      if (gate.release === null) throw new Error("exchange never started");
      gate.release(
        new Response(JSON.stringify({ access_token: NEW_TOKEN, expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const page = await callbackPromise;
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      expect(settled).toBe(true);
    } finally {
      h.manager.dispose();
    }
  });

  test("tab never opens: pending after the 15s phase says the tab does not seem to have opened", async () => {
    const h = makeHarness({ sleepMode: "immediate", simulateBrowserLoad: false });
    try {
      const result = await h.manager.login();
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS]);
      expect(h.openedUrls[0]).toContain("/start");
      expect(result.status).toBe("pending");
      if (result.status !== "pending") throw new Error("expected pending");
      expect(result.note).toContain("does not seem to have opened");
      expect(result.note).toContain("authorization_url");
      expect(result.note).toContain(h.manager.redirectUri());
      expect(result.note).toContain("registered");
      expect(result.note).not.toContain("could not be opened automatically");
      expect(h.manager.pending).toBe(true);
      expectNoSecrets(JSON.stringify(result));
    } finally {
      h.manager.dispose();
    }
  });

  test("slow browser start (10s into the 15s window) still returns authenticated in the same call", async () => {
    const h = makeHarness({ simulateBrowserLoad: false });
    try {
      const pending = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 1, "waiting for /start");
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS]);
      // Fake clock: the browser took 10s to load /start, inside the 15s window.
      h.nowRef.value += 10_000;
      const res = await h.startPage();
      const location = res.headers.get("location") ?? "";
      await res.body?.cancel();
      const page = await h.callback(`code=${CODE}&state=${stateOf(location)}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(pending).resolves.toMatchObject({ status: "authenticated" });
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS, LOGIN_REDIRECT_WAIT_MS]);
    } finally {
      h.manager.dispose();
    }
  });

  test("manual authorization_url without /start: the redirect alone finishes a waiting call", async () => {
    const h = makeHarness({
      simulateBrowserLoad: false,
      sleepImpl: async (_ms, idx) => {
        if (idx > 0) await new Promise<void>(() => {});
      },
    });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      if (first.status !== "pending") throw new Error("expected pending");
      expect(first.note).toContain("does not seem to have opened");

      const second = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 2, "second waiting");
      const page = await h.callback(`code=${CODE}&state=${stateOf(first.authorization_url)}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      // /start was opened but never requested; the outcome won in phase 1 both times.
      expect(h.authorizationUrls).toHaveLength(0);
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS, LOGIN_START_WAIT_MS]);
    } finally {
      h.manager.dispose();
    }
  });

  test("reopen needs a fresh /start request (a load from the previous tab does not count)", async () => {
    const h = makeHarness({
      simulateBrowserLoad: false,
      sleepImpl: async (_ms, idx) => {
        if (idx === 1) return;
        await new Promise<void>(() => {});
      },
    });
    try {
      const first = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 1, "first waiting for /start");
      const firstRes = await h.startPage();
      await firstRes.body?.cancel();
      const firstResult = await first;
      expect(firstResult.status).toBe("pending");
      expect(h.sleepCalls).toEqual([LOGIN_START_WAIT_MS, LOGIN_REDIRECT_WAIT_MS]);

      // The old tab requesting /start again must not satisfy the reopen.
      const stray = await h.startPage();
      await stray.body?.cancel();

      const second = h.manager.login();
      await waitFor(() => h.sleepCalls.length === 3, "second waiting for fresh /start");
      expect(h.sleepCalls[2]).toBe(LOGIN_START_WAIT_MS);

      const res = await h.startPage();
      const location = res.headers.get("location") ?? "";
      await res.body?.cancel();
      if (firstResult.status !== "pending") throw new Error("expected pending");
      expect(location).toBe(firstResult.authorization_url);
      const page = await h.callback(`code=${CODE}&state=${stateOf(location)}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
    } finally {
      h.manager.dispose();
    }
  });

  test("cancelled call stops waiting at once and stops counting as a waiter; the attempt stays open", async () => {
    const h = makeHarness();
    try {
      const controller = new AbortController();
      const first = h.manager.login({ signal: controller.signal });
      await waitFor(() => h.sleepCalls.length === 1, "first waiting");
      controller.abort();
      const firstResult = await first;
      expect(firstResult.status).toBe("pending");
      expect(h.manager.pending).toBe(true);
      expect(h.openedUrls).toHaveLength(1);

      const second = h.manager.login();
      await waitFor(() => h.openedUrls.length === 2, "reopen after cancel");
      await waitFor(() => h.sleepCalls.length === 2, "second waiting");
      const page = await h.callback(
        `code=${CODE}&state=${stateOf(h.authorizationUrls[1] as string)}`,
      );
      expect(page.status).toBe(200);
      await page.text();
      await expect(second).resolves.toMatchObject({ status: "authenticated" });
      expect(h.openedUrls).toHaveLength(2);
    } finally {
      h.manager.dispose();
    }
  });
});
