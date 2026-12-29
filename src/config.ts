import { parseArgs } from "node:util";
import { VERSION } from "./version.ts";

export const FOREVER_HOST = "https://forever.warcraftlogs.com";
export const DEFAULT_OAUTH_URL = `${FOREVER_HOST}/oauth/token`;
export const CLIENT_API_PATH = "/api/v2/client";
export const USER_API_PATH = "/api/v2/user";

export interface Config {
  clientId: string;
  clientSecret: string;
  userToken: string | undefined;
  baseUrl: string;
  oauthUrl: string;
}

export type ParseResult =
  | { kind: "help"; text: string }
  | { kind: "version"; text: string }
  | { kind: "error"; message: string }
  | { kind: "ok"; config: Config };

export const HELP_TEXT = `wclf-mcp v${VERSION} — Warcraft Logs Forever MCP server (GraphQL v2 API)

Usage:
  bunx wclf-mcp [options]
  wclf [options]

Options:
  --client-id <id>          Warcraft Logs OAuth client ID (overrides WCL_CLIENT_ID)
  --client-secret <secret>  Warcraft Logs OAuth client secret (overrides WCL_CLIENT_SECRET)
  --user-token <token>      Optional OAuth user token for /api/v2/user (overrides WCL_USER_TOKEN)
  --base-url <url>          Test-only override for GraphQL base host (default: ${FOREVER_HOST})
  --oauth-url <url>         Test-only override for OAuth token URL (default: ${DEFAULT_OAUTH_URL})
  --help, -h                Show this help and exit 0
  --version, -v             Show package version and exit 0

Environment variables:
  WCL_CLIENT_ID             Required OAuth client ID from https://forever.warcraftlogs.com/api/clients/
  WCL_CLIENT_SECRET         Required OAuth client secret (recommended over --client-secret)
  WCL_USER_TOKEN            Optional pre-obtained OAuth user access token (enables private logs
                            and bonus User Points by routing through /api/v2/user automatically)
  WCL_BASE_URL              Test-only override for GraphQL base host
  WCL_OAUTH_URL             Test-only override for OAuth token URL

Note: CLI flags override environment variables. Prefer environment variables so secrets
are not visible in process listings.

Browser login:
  Call the wclf_login tool to open Warcraft Logs authorization in the default browser
  and give this running server a user token (no restart, nothing stored). Before first
  use, register http://127.0.0.1:8765/callback as a redirect URI on your API client at
  https://forever.warcraftlogs.com/api/clients/.

MCP client configuration example:
  {
    "mcpServers": {
      "wclf": {
        "command": "bunx",
        "args": ["wclf-mcp"],
        "env": {
          "WCL_CLIENT_ID": "<your-client-id>",
          "WCL_CLIENT_SECRET": "<your-client-secret>"
        }
      }
    }
  }
`;

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, "");
}

function validateUrl(raw: string, label: string): string | undefined {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return `${label} must use https:// or http://`;
    }
    return undefined;
  } catch {
    return `${label} is not a valid URL`;
  }
}

export function parseConfig(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): ParseResult {
  let values: {
    "client-id"?: string;
    "client-secret"?: string;
    "user-token"?: string;
    "base-url"?: string;
    "oauth-url"?: string;
    help?: boolean;
    version?: boolean;
  };

  try {
    const parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        "client-id": { type: "string" },
        "client-secret": { type: "string" },
        "user-token": { type: "string" },
        "base-url": { type: "string" },
        "oauth-url": { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
    values = parsed.values;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      kind: "error",
      message: `Invalid arguments: ${detail}. Run with --help for usage.`,
    };
  }

  if (values.help) {
    return { kind: "help", text: HELP_TEXT };
  }
  if (values.version) {
    return { kind: "version", text: `${VERSION}\n` };
  }

  const clientId = nonEmpty(values["client-id"]) ?? nonEmpty(env.WCL_CLIENT_ID);
  const clientSecret = nonEmpty(values["client-secret"]) ?? nonEmpty(env.WCL_CLIENT_SECRET);
  const userToken = nonEmpty(values["user-token"]) ?? nonEmpty(env.WCL_USER_TOKEN);

  const missing: string[] = [];
  if (!clientId) missing.push("WCL_CLIENT_ID (--client-id)");
  if (!clientSecret) missing.push("WCL_CLIENT_SECRET (--client-secret)");

  if (missing.length > 0) {
    return {
      kind: "error",
      message: `Missing required Warcraft Logs credentials: ${missing.join(", ")}. Create a client at https://forever.warcraftlogs.com/api/clients/ and set these environment variables (or pass the flags).`,
    };
  }

  const baseUrlRaw = nonEmpty(values["base-url"]) ?? nonEmpty(env.WCL_BASE_URL) ?? FOREVER_HOST;
  const oauthUrlRaw =
    nonEmpty(values["oauth-url"]) ?? nonEmpty(env.WCL_OAUTH_URL) ?? DEFAULT_OAUTH_URL;

  const baseErr = validateUrl(baseUrlRaw, "WCL_BASE_URL");
  if (baseErr) return { kind: "error", message: baseErr };

  const oauthErr = validateUrl(oauthUrlRaw, "WCL_OAUTH_URL");
  if (oauthErr) return { kind: "error", message: oauthErr };

  return {
    kind: "ok",
    config: {
      clientId: clientId as string,
      clientSecret: clientSecret as string,
      userToken,
      baseUrl: normalizeBaseUrl(baseUrlRaw),
      oauthUrl: oauthUrlRaw,
    },
  };
}
