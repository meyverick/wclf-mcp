import { describe, expect, test } from "bun:test";
import { LOGIN_ANNOTATIONS, READ_ONLY_ANNOTATIONS, TOOL_NAMES } from "../src/server.ts";
import { SERVER_NAME, VERSION } from "../src/version.ts";
import { runCli, spawnServer } from "./harness.ts";

describe("CLI and stdio smoke", () => {
  test("--help prints usage with env vars and exits 0 without credentials", async () => {
    const res = await runCli(["--help"]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("WCL_CLIENT_ID");
    expect(res.stdout).toContain("WCL_CLIENT_SECRET");
    expect(res.stdout).toContain("WCL_USER_TOKEN");
    expect(res.stdout).toContain("forever.warcraftlogs.com");
    expect(res.stdout).toContain("wclf_login");
    expect(res.stdout).toContain("http://127.0.0.1:8765/callback");
  });

  test("--version prints package version and exits 0 without credentials", async () => {
    const res = await runCli(["--version"]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe(VERSION);
  });

  test("missing credentials exits 1 naming missing env vars", async () => {
    const res = await runCli([]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("WCL_CLIENT_ID");
    expect(res.stderr).toContain("WCL_CLIENT_SECRET");
  });

  test("stdio handshake returns serverInfo.name 'wclf' and lists exact 15 tools", async () => {
    const session = spawnServer([], {
      WCL_CLIENT_ID: "smoke-id",
      WCL_CLIENT_SECRET: "smoke-secret",
    });

    session.send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      },
    });
    const init = await session.nextResponse();
    const result = init.result as { serverInfo: { name: string; version: string } };
    expect(result.serverInfo.name).toBe(SERVER_NAME);
    expect(result.serverInfo.version).toBe(VERSION);

    session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    session.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const listResp = await session.nextResponse();
    const listResult = listResp.result as {
      tools: Array<{ name: string; annotations?: Record<string, unknown> }>;
    };
    const names = listResult.tools.map((t) => t.name).sort();
    expect(names).toEqual([...TOOL_NAMES].sort());
    expect(listResult.tools).toHaveLength(15);
    for (const tool of listResult.tools) {
      if (tool.name === "wclf_login") {
        expect(tool.annotations).toEqual(LOGIN_ANNOTATIONS);
      } else {
        expect(tool.annotations).toEqual(READ_ONLY_ANNOTATIONS);
      }
    }

    const closed = await session.close();
    expect(closed.stderr).toBe("");
    for (const line of closed.stdoutLines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});
