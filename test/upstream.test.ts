import { describe, expect, test } from "bun:test";
import { FOREVER_HOST } from "../src/config.ts";
import { WclfError } from "../src/errors.ts";
import { Upstream } from "../src/upstream.ts";

function makeUpstream(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
  opts: { userToken?: string; now?: () => number; logs?: string[] } = {},
) {
  const logs = opts.logs ?? [];
  return new Upstream({
    config: {
      clientId: "cid",
      clientSecret: "SECRET_CLIENT_VALUE",
      userToken: opts.userToken,
      baseUrl: FOREVER_HOST,
      oauthUrl: `${FOREVER_HOST}/oauth/token`,
    },
    now: opts.now,
    sleep: async () => {},
    log: (line) => logs.push(line),
    fetchImpl: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/oauth/token")) {
        return new Response(
          JSON.stringify({ access_token: "APP_TOKEN_SECRET", expires_in: 3600 }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return handler(url, init);
    },
  });
}

describe("Upstream", () => {
  test("routes to /api/v2/user automatically when userToken is set, unless opted out", async () => {
    const urls: string[] = [];
    const authHeaders: string[] = [];
    const upstream = makeUpstream(
      (url, init) => {
        urls.push(url);
        const h = init?.headers as Record<string, string>;
        authHeaders.push(h.Authorization ?? "");
        return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
      },
      { userToken: "USER_TOKEN_SECRET" },
    );

    await upstream.execute({ tool: "wclf_world", query: "{ ok }", cacheTier: "none" });
    await upstream.execute({
      tool: "wclf_world",
      query: "{ ok }",
      cacheTier: "none",
      useUserAuth: false,
    });

    expect(urls).toEqual([`${FOREVER_HOST}/api/v2/user`, `${FOREVER_HOST}/api/v2/client`]);
    expect(authHeaders).toEqual(["Bearer USER_TOKEN_SECRET", "Bearer APP_TOKEN_SECRET"]);
  });

  test("onlySpendUserPoints fails locally with user_token_missing when no user token", async () => {
    let called = false;
    const upstream = makeUpstream(() => {
      called = true;
      return new Response("{}", { status: 200 });
    });

    try {
      await upstream.execute({
        tool: "wclf_report_table",
        query: "{ x }",
        cacheTier: "none",
        onlySpendUserPoints: true,
      });
      throw new Error("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(WclfError);
      expect((err as WclfError).code).toBe("user_token_missing");
      expect(called).toBe(false);
    }
  });

  test("app-token 401 refreshes token once and succeeds", async () => {
    let gqlCalls = 0;
    const upstream = makeUpstream(() => {
      gqlCalls += 1;
      if (gqlCalls === 1) return new Response("Unauthorized", { status: 401 });
      return new Response(JSON.stringify({ data: { ok: 1 } }), { status: 200 });
    });

    const out = await upstream.execute({ tool: "wclf_world", query: "{ ok }", cacheTier: "none" });
    expect(out).toEqual({ ok: 1 });
    expect(gqlCalls).toBe(2);
  });

  test("user-token 401/403 returns user_token_invalid without retrying", async () => {
    let calls = 0;
    const upstream = makeUpstream(
      () => {
        calls += 1;
        return new Response("Forbidden", { status: 403 });
      },
      { userToken: "BAD_USER_TOK" },
    );

    try {
      await upstream.execute({
        tool: "wclf_user",
        query: "{ userData { currentUser { id } } }",
        cacheTier: "none",
      });
      throw new Error("should throw");
    } catch (err) {
      expect((err as WclfError).code).toBe("user_token_invalid");
      expect(calls).toBe(1);
    }
  });

  test("429 retries once when Retry-After <= 10s, fails fast when > 10s", async () => {
    let calls = 0;
    const shortRetry = makeUpstream(() => {
      calls += 1;
      if (calls === 1)
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "2" } });
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    });
    expect(
      await shortRetry.execute({ tool: "wclf_world", query: "{ ok }", cacheTier: "none" }),
    ).toEqual({ ok: true });
    expect(calls).toBe(2);

    let longCalls = 0;
    const longRetry = makeUpstream(() => {
      longCalls += 1;
      return new Response("rate limited", { status: 429, headers: { "Retry-After": "1800" } });
    });
    await expect(
      longRetry.execute({ tool: "wclf_world", query: "{ ok }", cacheTier: "none" }),
    ).rejects.toMatchObject({ code: "rate_limit" });
    expect(longCalls).toBe(1);
  });

  test("retries once on 503 and on HTML 404 edge response", async () => {
    let c1 = 0;
    const u1 = makeUpstream(() => {
      c1 += 1;
      if (c1 === 1) return new Response("err", { status: 503 });
      return new Response(JSON.stringify({ data: { recovered: true } }), { status: 200 });
    });
    expect(await u1.execute({ tool: "wclf_world", query: "{ r }", cacheTier: "none" })).toEqual({
      recovered: true,
    });
    expect(c1).toBe(2);

    let c2 = 0;
    const u2 = makeUpstream(() => {
      c2 += 1;
      if (c2 === 1) {
        return new Response("<!DOCTYPE html><html><body>404 Not Found</body></html>", {
          status: 404,
          headers: { "Content-Type": "text/html" },
        });
      }
      return new Response(JSON.stringify({ data: { edgeOk: true } }), { status: 200 });
    });
    expect(await u2.execute({ tool: "wclf_world", query: "{ e }", cacheTier: "none" })).toEqual({
      edgeOk: true,
    });
    expect(c2).toBe(2);
  });

  test("maps GraphQL permission error with null data to graphql_error with hint and preserves partial errors", async () => {
    const logs: string[] = [];
    const u1 = makeUpstream(
      () =>
        new Response(
          JSON.stringify({
            data: null,
            errors: [{ message: "You do not have permission to view this report." }],
          }),
          { status: 200 },
        ),
      { logs },
    );

    try {
      await u1.execute({
        tool: "wclf_report",
        query: "{ reportData { report { code } } }",
        cacheTier: "live",
      });
      throw new Error("should throw");
    } catch (err) {
      const we = err as WclfError;
      expect(we.code).toBe("graphql_error");
      expect(we.hint).toContain("WCL_USER_TOKEN");
      expect(we.graphqlErrors).toHaveLength(1);
    }

    const u2 = makeUpstream(
      () =>
        new Response(
          JSON.stringify({
            data: { ok: true },
            errors: [{ message: "Partial failure" }],
          }),
          { status: 200 },
        ),
    );
    const partial = await u2.execute({
      tool: "wclf_graphql",
      query: "{ ok }",
      cacheTier: "dynamic",
    });
    expect(partial).toEqual({
      data: { ok: true },
      errors: [{ message: "Partial failure" }],
    });
    expect(u2.cacheStats.entries).toBe(0);

    // Verify telemetry never leaks secrets
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain("SECRET_CLIENT_VALUE");
      expect(line).not.toContain("APP_TOKEN_SECRET");
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(parsed).toHaveProperty("tool");
      expect(parsed).toHaveProperty("endpoint");
      expect(parsed).toHaveProperty("status");
      expect(parsed).toHaveProperty("duration_ms");
      expect(parsed).toHaveProperty("cache");
    }
  });

  test("updates rateLimitSnapshot when rateLimitData is returned", async () => {
    const upstream = makeUpstream(
      () =>
        new Response(
          JSON.stringify({
            data: {
              rateLimitData: {
                limitPerHour: 1000,
                pointsSpentThisHour: 12,
                pointsResetIn: 3000,
                databaseLimitPerHour: 250,
                databasePointsSpentThisHour: 4,
                userHasRemainingPoints: null,
                userPointsResetIn: null,
              },
            },
          }),
          { status: 200 },
        ),
    );

    await upstream.execute({
      tool: "wclf_status",
      query: "{ rateLimitData { limitPerHour } }",
      cacheTier: "none",
    });
    expect(upstream.lastRateLimit?.limitPerHour).toBe(1000);
    expect(upstream.lastRateLimit?.databaseLimitPerHour).toBe(250);
    expect(upstream.lastRateLimit?.pointsSpentThisHour).toBe(12);
  });

  test("null extracted node maps to not_found with Forever ruleset hint for character", async () => {
    const upstream = makeUpstream(
      () =>
        new Response(JSON.stringify({ data: { characterData: { character: null } } }), {
          status: 200,
        }),
    );

    try {
      await upstream.execute({
        tool: "wclf_character",
        query: "{ characterData { character { id } } }",
        extractPath: ["characterData", "character"],
        cacheTier: "dynamic",
      });
      throw new Error("should throw");
    } catch (err) {
      const we = err as WclfError;
      expect(we.code).toBe("not_found");
      expect(we.hint).toContain("roleplay-pvp");
    }
  });

  test("field-level GraphQL error with null extracted node throws graphql_error with hint", async () => {
    const upstream = makeUpstream(
      () =>
        new Response(
          JSON.stringify({
            data: { reportData: { report: null } },
            errors: [{ message: "You do not have permission to view this report." }],
          }),
          { status: 200 },
        ),
    );

    try {
      await upstream.execute({
        tool: "wclf_report",
        query: "{ reportData { report { code } } }",
        extractPath: ["reportData", "report"],
        cacheTier: "live",
      });
      throw new Error("should throw");
    } catch (err) {
      const we = err as WclfError;
      expect(we.code).toBe("graphql_error");
      expect(we.hint).toContain("WCL_USER_TOKEN");
    }
  });

  test("persistent 401 after app-token refresh throws unauthorized", async () => {
    let calls = 0;
    const upstream = makeUpstream(() => {
      calls += 1;
      return new Response("Unauthorized", { status: 401 });
    });

    await expect(
      upstream.execute({ tool: "wclf_world", query: "{ ok }", cacheTier: "none" }),
    ).rejects.toMatchObject({ code: "unauthorized", status: 401 });
    expect(calls).toBe(2);
  });

  test("timeout and network errors map to structured codes without leaking secrets", async () => {
    const timeoutUpstream = makeUpstream(() => {
      const err = new Error("Aborted");
      err.name = "TimeoutError";
      throw err;
    });
    await expect(
      timeoutUpstream.execute({ tool: "wclf_world", query: "{ ok }", cacheTier: "none" }),
    ).rejects.toMatchObject({ code: "timeout" });

    const netUpstream = makeUpstream(() => {
      throw new Error("ECONNREFUSED SECRET_CLIENT_VALUE");
    });
    try {
      await netUpstream.execute({ tool: "wclf_world", query: "{ ok }", cacheTier: "none" });
      throw new Error("should throw");
    } catch (err) {
      const we = err as WclfError;
      expect(we.code).toBe("network");
      expect(we.message).not.toContain("SECRET_CLIENT_VALUE");
    }
  });

  test("Database point exhaustion GraphQL error carries DB-points hint", async () => {
    const upstream = makeUpstream(
      () =>
        new Response(
          JSON.stringify({
            data: null,
            errors: [{ message: "You have exceeded your database point limit for this hour." }],
          }),
          { status: 200 },
        ),
    );
    try {
      await upstream.execute({ tool: "wclf_reports", query: "{ x }", cacheTier: "dynamic" });
      throw new Error("should throw");
    } catch (err) {
      const we = err as WclfError;
      expect(we.code).toBe("rate_limit");
      expect(we.hint).toContain("databaseLimitPerHour");
    }
  });
});
