import { WclfError } from "./errors.ts";

const REFRESH_BUFFER_MS = 60_000;
const TOKEN_TIMEOUT_MS = 15_000;

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface AuthManagerOptions {
  clientId: string;
  clientSecret: string;
  oauthUrl: string;
  fetchImpl?: FetchLike;
  now?: () => number;
}

interface TokenResponse {
  access_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
}

/**
 * Manages the OAuth 2.0 Client Credentials token for Warcraft Logs Forever.
 * Shares one in-flight token request across concurrent callers and renews proactively
 * 60 seconds before expiry.
 */
export class AuthManager {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly oauthUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  private cached: CachedToken | null = null;
  private pending: Promise<string> | null = null;

  constructor(options: AuthManagerOptions) {
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.oauthUrl = options.oauthUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  get currentToken(): string | undefined {
    return this.cached?.accessToken;
  }

  async getToken(): Promise<string> {
    if (this.cached && this.now() < this.cached.expiresAt - REFRESH_BUFFER_MS) {
      return this.cached.accessToken;
    }
    if (this.pending) {
      return this.pending;
    }
    this.pending = this.mintToken().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  invalidate(): void {
    this.cached = null;
  }

  private async mintToken(): Promise<string> {
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64");
    let response: Response;
    try {
      response = await this.fetchImpl(this.oauthUrl, {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new WclfError({
          code: "timeout",
          message: `OAuth token request timed out after ${TOKEN_TIMEOUT_MS / 1000}s at /oauth/token`,
        });
      }
      throw new WclfError({
        code: "network",
        message: "Failed to reach Warcraft Logs OAuth endpoint (/oauth/token).",
      });
    }

    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new WclfError({
          code: "unauthorized",
          status: response.status,
          message: `Warcraft Logs OAuth rejected client credentials (HTTP ${response.status}).`,
          hint: "Verify WCL_CLIENT_ID and WCL_CLIENT_SECRET at https://forever.warcraftlogs.com/api/clients/.",
        });
      }
      throw new WclfError({
        code: "upstream",
        status: response.status,
        message: `Warcraft Logs OAuth endpoint returned HTTP ${response.status}.`,
      });
    }

    let body: TokenResponse;
    try {
      body = (await response.json()) as TokenResponse;
    } catch {
      throw new WclfError({
        code: "upstream",
        status: response.status,
        message: "Warcraft Logs OAuth endpoint returned invalid JSON.",
      });
    }

    if (typeof body.access_token !== "string" || body.access_token.length === 0) {
      throw new WclfError({
        code: "upstream",
        status: response.status,
        message: "Warcraft Logs OAuth response did not include an access_token.",
      });
    }

    const expiresInSec =
      typeof body.expires_in === "number" && Number.isFinite(body.expires_in) && body.expires_in > 0
        ? body.expires_in
        : 3600;

    this.cached = {
      accessToken: body.access_token,
      expiresAt: this.now() + expiresInSec * 1000,
    };
    return this.cached.accessToken;
  }
}
