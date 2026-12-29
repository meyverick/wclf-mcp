import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { FOREVER_HOST } from "../src/config.ts";
import { LoginManager } from "../src/login.ts";
import {
  createServer,
  LOGIN_ANNOTATIONS,
  READ_ONLY_ANNOTATIONS,
  TOOL_NAMES,
} from "../src/server.ts";
import { Upstream } from "../src/upstream.ts";

const CLIENT_SECRET = "LOGIN_CLIENT_SECRET_VALUE";
const CODE = "AUTH_CODE_SECRET_VALUE";
const NEW_TOKEN = "LOGIN_NEW_TOKEN_VALUE";
const REFRESH_TOKEN = "REFRESH_TOKEN_SHOULD_BE_IGNORED";
const OLD_TOKEN = "CONFIGURED_OLD_TOKEN";
const NOW_START = 1_700_000_000_000;
const SECRET_VALUES = [CODE, NEW_TOKEN, REFRESH_TOKEN, CLIENT_SECRET];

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

describe("wclf_login tool and wclf_status integration", () => {
  test("15 tools with login annotations; status before/during/after; wclf_user uses the new token", async () => {
    const gqlAuth: string[] = [];
    const gqlUrls: string[] = [];
    const config = {
      clientId: "test-client-id",
      clientSecret: CLIENT_SECRET,
      userToken: OLD_TOKEN,
      baseUrl: FOREVER_HOST,
      oauthUrl: `${FOREVER_HOST}/oauth/token`,
    };
    const upstream = new Upstream({
      config,
      log: () => {},
      sleep: async () => {},
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "APP_TOKEN", expires_in: 3600 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        gqlUrls.push(url);
        const headers = init?.headers as Record<string, string> | undefined;
        gqlAuth.push(headers?.Authorization ?? "");
        return new Response(
          JSON.stringify({
            data: { userData: { currentUser: { id: 7, name: "Tester" } } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    const openedUrls: string[] = [];
    const authorizationUrls: string[] = [];
    const manager = new LoginManager({
      config,
      onToken: upstream,
      port: 0,
      now: () => NOW_START,
      sleep: async () => {},
      openBrowser: async (url) => {
        // Simulate a browser loading the local /start page.
        const res = await fetch(url, { redirect: "manual" });
        authorizationUrls.push(res.headers.get("location") ?? "");
        await res.body?.cancel();
        openedUrls.push(url);
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            access_token: NEW_TOKEN,
            expires_in: 7200,
            refresh_token: REFRESH_TOKEN,
            token_type: "Bearer",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      log: () => {},
    });

    const server = createServer(upstream, manager);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const toolText = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      return {
        isError: Boolean(res.isError),
        text: ((res.content as Array<{ text: string }>)[0]?.text ?? "") as string,
      };
    };

    try {
      const listed = await client.listTools();
      expect(listed.tools).toHaveLength(15);
      expect(listed.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
      for (const tool of listed.tools) {
        expect(tool.annotations).toEqual(
          tool.name === "wclf_login" ? LOGIN_ANNOTATIONS : READ_ONLY_ANNOTATIONS,
        );
      }

      const before = JSON.parse((await toolText("wclf_status", {})).text) as Record<
        string,
        unknown
      >;
      expect(before.user_token_configured).toBe(true);
      expect(before.user_token_source).toBe("configured");
      expect(before.user_token_expires_at).toBeNull();
      expect(before.login_pending).toBe(false);

      const loginPending = await toolText("wclf_login", {});
      expect(loginPending.isError).toBe(false);
      const pendingParsed = JSON.parse(loginPending.text) as Record<string, unknown>;
      expect(pendingParsed.status).toBe("pending");
      expect(typeof pendingParsed.authorization_url).toBe("string");
      expectNoSecrets(loginPending.text);
      expect(openedUrls).toHaveLength(1);
      expect(openedUrls[0]).toContain("/start");
      const startKey = new URL(openedUrls[0] as string).searchParams.get("k");
      if (!startKey) throw new Error("opened start URL has no key");
      expect(startKey).toMatch(/^[0-9a-f]{64}$/);
      expect(loginPending.text).not.toContain(startKey);
      expect(pendingParsed.authorization_url).not.toContain(startKey);
      expect(pendingParsed.authorization_url).toBe(authorizationUrls[0]);

      const during = JSON.parse((await toolText("wclf_status", {})).text) as Record<
        string,
        unknown
      >;
      expect(during.login_pending).toBe(true);
      expect(during.user_token_source).toBe("configured");

      const port = manager.listenerPort;
      if (port === null) throw new Error("listener port missing");
      const page = await fetch(
        `http://127.0.0.1:${port}/callback?code=${CODE}&state=${stateOf(authorizationUrls[0] as string)}`,
      );
      expect(page.status).toBe(200);
      expectNoSecrets(await page.text());

      const loginDone = await toolText("wclf_login", {});
      expect(loginDone.isError).toBe(false);
      const expectedExpiry = new Date(NOW_START + 7200_000).toISOString();
      expect(JSON.parse(loginDone.text)).toEqual({
        status: "authenticated",
        expires_at: expectedExpiry,
      });
      expectNoSecrets(loginDone.text);
      expect(openedUrls).toHaveLength(1);

      const after = JSON.parse((await toolText("wclf_status", {})).text) as Record<string, unknown>;
      expect(after.user_token_source).toBe("login");
      expect(after.user_token_expires_at).toBe(expectedExpiry);
      expect(after.login_pending).toBe(false);
      expect(after.endpoint).toBe("/api/v2/user");
      expectNoSecrets(JSON.stringify(after));

      const user = await toolText("wclf_user", { section: "current" });
      expect(user.isError).toBe(false);
      expect(user.text).toContain("Tester");
      expect(gqlAuth[gqlAuth.length - 1]).toBe(`Bearer ${NEW_TOKEN}`);
      expect(gqlUrls[gqlUrls.length - 1]).toBe(`${FOREVER_HOST}/api/v2/user`);
      expectNoSecrets(user.text);
    } finally {
      manager.dispose();
      await client.close();
      await server.close();
    }
  });

  test("cancelled wclf_login through the MCP client stops counting as a waiter; next call reopens", async () => {
    const config = {
      clientId: "test-client-id",
      clientSecret: CLIENT_SECRET,
      userToken: undefined,
      baseUrl: FOREVER_HOST,
      oauthUrl: `${FOREVER_HOST}/oauth/token`,
    };
    const upstream = new Upstream({ config, log: () => {} });
    const openedUrls: string[] = [];
    const authorizationUrls: string[] = [];
    const manager = new LoginManager({
      config,
      onToken: upstream,
      port: 0,
      now: () => NOW_START,
      sleep: () => new Promise<void>(() => {}),
      openBrowser: async (url) => {
        const res = await fetch(url, { redirect: "manual" });
        authorizationUrls.push(res.headers.get("location") ?? "");
        await res.body?.cancel();
        openedUrls.push(url);
      },
      fetchImpl: async () =>
        new Response(JSON.stringify({ access_token: NEW_TOKEN, expires_in: 7200 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      log: () => {},
    });
    const server = createServer(upstream, manager);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const controller = new AbortController();
      const first = client.callTool({ name: "wclf_login", arguments: {} }, CallToolResultSchema, {
        signal: controller.signal,
      });
      await waitFor(() => openedUrls.length === 1, "first browser open");
      expect(openedUrls[0]).toContain("/start");
      controller.abort();
      await expect(first).rejects.toThrow();
      // Give the in-memory transport a moment to deliver the cancellation.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(manager.pending).toBe(true);

      const second = client.callTool({ name: "wclf_login", arguments: {} });
      await waitFor(() => openedUrls.length === 2, "reopen after cancel");
      expect(openedUrls[1]).toContain("/start");
      const port = manager.listenerPort;
      if (port === null) throw new Error("listener port missing");
      const page = await fetch(
        `http://127.0.0.1:${port}/callback?code=${CODE}&state=${stateOf(authorizationUrls[1] as string)}`,
      );
      expect(page.status).toBe(200);
      expectNoSecrets(await page.text());
      const res = await second;
      expect(res.isError).toBeFalsy();
      const text = ((res.content as Array<{ text: string }>)[0]?.text ?? "") as string;
      expect(JSON.parse(text)).toMatchObject({ status: "authenticated" });
      expectNoSecrets(text);
      expect(openedUrls).toHaveLength(2);
    } finally {
      manager.dispose();
      await client.close();
      await server.close();
    }
  });
});

describe("subprocess exit", () => {
  test("a subprocess with an open login attempt exits promptly when stdin closes", async () => {
    const fixturePath = resolve(import.meta.dir, "fixtures", "login-server.ts");
    const proc = Bun.spawn(["bun", fixturePath], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    let stdoutText = "";
    let stderrText = "";
    const pumpStdout = (async () => {
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        stdoutText += decoder.decode(value, { stream: true });
      }
    })();
    const pumpStderr = (async () => {
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        stderrText += decoder.decode(value, { stream: true });
      }
    })();

    try {
      const send = (message: Record<string, unknown>) => {
        proc.stdin.write(`${JSON.stringify(message)}\n`);
      };
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      });
      await waitFor(() => stdoutText.includes('"id":1'), "initialize response");
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "wclf_login", arguments: {} },
      });
      await waitFor(
        () => stderrText.includes("fixture-opener-called /start"),
        "login attempt open",
      );

      proc.stdin.end();
      const exitCode = await Promise.race([
        proc.exited,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("fixture process did not exit")), 4000);
        }),
      ]);
      expect(exitCode).toBe(0);
    } finally {
      if (proc.exitCode === null) proc.kill();
      await Promise.allSettled([pumpStdout, pumpStderr]);
    }
  }, 15_000);
});
