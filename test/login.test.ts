import { describe, expect, test } from "bun:test";
import { FOREVER_HOST } from "../src/config.ts";
import { WclfError } from "../src/errors.ts";
import {
  type BrowserOpener,
  browserCommand,
  createBrowserOpener,
  LOGIN_ATTEMPT_TTL_MS,
  LOGIN_WAIT_MS,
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
    initialToken?: string;
    port?: number;
  } = {},
) {
  const logs: string[] = [];
  const openedUrls: string[] = [];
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
      ((url) => {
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

  async function expectPortClosed(port: number): Promise<void> {
    await expect(fetch(`http://127.0.0.1:${port}/callback?state=x`)).rejects.toThrow();
  }

  return {
    manager,
    config,
    logs,
    openedUrls,
    exchangeCalls,
    sleepCalls,
    timers,
    nowRef,
    sinkCalls,
    sinkState,
    callback,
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
      const authUrl = new URL(h.openedUrls[0] as string);
      expect(authUrl.origin + authUrl.pathname).toBe(
        "https://forever.warcraftlogs.com/oauth/authorize",
      );
      expect(authUrl.searchParams.get("client_id")).toBe("test-client-id");
      expect(authUrl.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:0/callback");
      expect(authUrl.searchParams.get("response_type")).toBe("code");
      expect(authUrl.searchParams.get("state")).toMatch(/^[0-9a-f]{64}$/);
      expect(h.manager.pending).toBe(true);
      const port = h.manager.listenerPort;
      if (port === null) throw new Error("listener port missing");

      const page = await h.callback(`code=${CODE}&state=${stateOf(h.openedUrls[0] as string)}`);
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toContain("no-store");
      expect(page.headers.get("referrer-policy")).toBe("no-referrer");
      const pageText = await page.text();
      expect(pageText).toContain("Login successful");
      expect(pageText).toContain("close this tab");
      expect(pageText).toContain("window.close()");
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
    } finally {
      h.manager.dispose();
    }
  });

  test("wrong state is ignored (no exchange, attempt stays open), then correct state succeeds", async () => {
    const h = makeHarness({ initialToken: OLD_TOKEN });
    try {
      const pending = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const goodState = stateOf(h.openedUrls[0] as string);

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
        `error=access_denied&error_description=denied%20by%20user&state=${stateOf(h.openedUrls[0] as string)}`,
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

      const page = await h.callback(`code=${CODE}&state=${stateOf(h.openedUrls[0] as string)}`);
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
      const page = await h.callback(`code=${CODE}&state=${stateOf(h.openedUrls[0] as string)}`);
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
      const page = await h.callback(`code=${CODE}&state=${stateOf(h.openedUrls[0] as string)}`);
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
      const page = await h.callback(`code=${CODE}&state=${stateOf(h.openedUrls[0] as string)}`);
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

  test("slow user gets pending after the 45s wait with authorization_url and redirect note", async () => {
    const h = makeHarness({ sleepMode: "immediate" });
    try {
      const result = await h.manager.login();
      expect(h.sleepCalls).toEqual([LOGIN_WAIT_MS]);
      expect(result.status).toBe("pending");
      if (result.status !== "pending") throw new Error("expected pending");
      expect(new URL(result.authorization_url).searchParams.get("response_type")).toBe("code");
      expect(result.note).toContain(h.manager.redirectUri());
      expect(result.note).toContain("registered");
      expect(result.note).toContain("wclf_login again");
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
      expect(h.manager.pending).toBe(true);
      const port = h.manager.listenerPort;
      if (port === null) throw new Error("listener port missing");
      h.manager.dispose();
      await h.expectPortClosed(port);
    } finally {
      h.manager.dispose();
    }
  });

  test("after a failed browser open only the starting call returns at once; later calls join and wait", async () => {
    const h = makeHarness({
      opener: () => {
        throw new Error("spawn ENOENT xdg-open");
      },
    });
    try {
      const first = await h.manager.login();
      expect(first.status).toBe("pending");
      if (first.status !== "pending") throw new Error("expected pending");
      expect(h.sleepCalls).toEqual([]);
      const state = stateOf(first.authorization_url);

      let secondSettled = false;
      const second = h.manager.login().then((result) => {
        secondSettled = true;
        return result;
      });
      await waitFor(() => h.sleepCalls.length === 1, "joined call waiting");
      expect(h.sleepCalls).toEqual([LOGIN_WAIT_MS]);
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

  test("second call joins the open attempt without a second browser tab", async () => {
    const h = makeHarness();
    try {
      const first = h.manager.login();
      await waitFor(() => h.openedUrls.length === 1, "browser opener");
      const second = h.manager.login();
      await waitFor(() => h.sleepCalls.length >= 2, "both calls waiting");
      expect(h.openedUrls).toHaveLength(1);

      const page = await h.callback(`code=${CODE}&state=${stateOf(h.openedUrls[0] as string)}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(first).resolves.toMatchObject({ status: "authenticated" });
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
      const firstState = stateOf(h.openedUrls[0] as string);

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
      expect(stateOf(h.openedUrls[1] as string)).not.toBe(firstState);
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
        `error=access_denied&state=${stateOf(h.openedUrls[0] as string)}`,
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
      const firstState = stateOf(h.openedUrls[0] as string);
      const firstPort = h.manager.listenerPort;
      if (firstPort === null) throw new Error("listener port missing");

      h.nowRef.value += LOGIN_ATTEMPT_TTL_MS + 1;
      expect(h.manager.pending).toBe(false);

      const second = await h.manager.login();
      expect(second.status).toBe("pending");
      expect(h.openedUrls).toHaveLength(2);
      expect(stateOf(h.openedUrls[1] as string)).not.toBe(firstState);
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
      const state = stateOf(h.openedUrls[0] as string);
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
      const page = await h.callback(`code=${CODE}&state=${stateOf(h.openedUrls[0] as string)}`);
      expect(page.status).toBe(200);
      await page.text();
      await expect(pending).resolves.toEqual({ status: "authenticated", expires_at: null });
      expect(h.sinkCalls).toEqual([{ token: NEW_TOKEN, expiresAt: null }]);
    } finally {
      h.manager.dispose();
    }
  });
});
