import { describe, expect, test } from "bun:test";
import { AuthManager } from "../src/auth.ts";
import { WclfError } from "../src/errors.ts";

describe("AuthManager", () => {
  test("caches token and renews proactively 60s before expiry", async () => {
    let nowMs = 1_000_000;
    let calls = 0;
    const auth = new AuthManager({
      clientId: "cid",
      clientSecret: "csecret",
      oauthUrl: "https://forever.warcraftlogs.com/oauth/token",
      now: () => nowMs,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({ access_token: `tok-${calls}`, expires_in: 300 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    expect(await auth.getToken()).toBe("tok-1");
    nowMs += 200_000; // 100s left -> still valid
    expect(await auth.getToken()).toBe("tok-1");
    expect(calls).toBe(1);

    nowMs += 50_000; // 50s left -> proactive renewal
    expect(await auth.getToken()).toBe("tok-2");
    expect(calls).toBe(2);
  });

  test("five concurrent callers share a single token POST", async () => {
    let calls = 0;
    const auth = new AuthManager({
      clientId: "cid",
      clientSecret: "csecret",
      oauthUrl: "https://forever.warcraftlogs.com/oauth/token",
      fetchImpl: async () => {
        calls += 1;
        await Bun.sleep(15);
        return new Response(JSON.stringify({ access_token: "shared-tok", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    const results = await Promise.all([
      auth.getToken(),
      auth.getToken(),
      auth.getToken(),
      auth.getToken(),
      auth.getToken(),
    ]);
    expect(calls).toBe(1);
    expect(results).toEqual(["shared-tok", "shared-tok", "shared-tok", "shared-tok", "shared-tok"]);
  });

  test("invalid credentials throw unauthorized without leaking secret", async () => {
    const secret = "ultra-secret-token-123";
    const auth = new AuthManager({
      clientId: "cid",
      clientSecret: secret,
      oauthUrl: "https://forever.warcraftlogs.com/oauth/token",
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 }),
    });

    try {
      await auth.getToken();
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(WclfError);
      const we = err as WclfError;
      expect(we.code).toBe("unauthorized");
      expect(we.message).not.toContain(secret);
    }
  });
});
