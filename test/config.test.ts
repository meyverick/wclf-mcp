import { describe, expect, test } from "bun:test";
import { DEFAULT_OAUTH_URL, FOREVER_HOST, parseConfig } from "../src/config.ts";

describe("parseConfig", () => {
  test("reads credentials from env and defaults to Forever host", () => {
    const res = parseConfig([], {
      WCL_CLIENT_ID: "env-id",
      WCL_CLIENT_SECRET: "env-secret",
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.config.clientId).toBe("env-id");
    expect(res.config.clientSecret).toBe("env-secret");
    expect(res.config.userToken).toBeUndefined();
    expect(res.config.baseUrl).toBe(FOREVER_HOST);
    expect(res.config.oauthUrl).toBe(DEFAULT_OAUTH_URL);
  });

  test("CLI flags override environment variables", () => {
    const res = parseConfig(
      ["--client-id", "flag-id", "--client-secret", "flag-secret", "--user-token", "flag-user"],
      {
        WCL_CLIENT_ID: "env-id",
        WCL_CLIENT_SECRET: "env-secret",
        WCL_USER_TOKEN: "env-user",
      },
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.config.clientId).toBe("flag-id");
    expect(res.config.clientSecret).toBe("flag-secret");
    expect(res.config.userToken).toBe("flag-user");
  });

  test("missing credentials returns secret-free error naming variables", () => {
    const secretVal = "super-secret-value-xyz";
    const res = parseConfig([], { WCL_CLIENT_SECRET: secretVal });
    expect(res.kind).toBe("error");
    if (res.kind !== "error") return;
    expect(res.message).toContain("WCL_CLIENT_ID");
    expect(res.message).not.toContain(secretVal);
  });

  test("rejects unknown flags and invalid base URLs", () => {
    expect(
      parseConfig(["--flavor", "retail"], { WCL_CLIENT_ID: "a", WCL_CLIENT_SECRET: "b" }).kind,
    ).toBe("error");
    expect(
      parseConfig(["--base-url", "ftp://bad"], { WCL_CLIENT_ID: "a", WCL_CLIENT_SECRET: "b" }).kind,
    ).toBe("error");
  });
});
