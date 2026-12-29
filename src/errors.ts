export type ErrorCode =
  | "validation"
  | "config"
  | "unauthorized"
  | "user_token_missing"
  | "user_token_invalid"
  | "login_failed"
  | "not_found"
  | "rate_limit"
  | "graphql_error"
  | "upstream"
  | "timeout"
  | "network";

export interface GraphQLErrorItem {
  message: string;
  locations?: Array<{ line: number; column: number }>;
  path?: Array<string | number>;
  extensions?: Record<string, unknown>;
}

export interface WclfErrorPayload {
  code: ErrorCode;
  message: string;
  status?: number;
  hint?: string;
  graphqlErrors?: GraphQLErrorItem[];
}

export class WclfError extends Error {
  readonly code: ErrorCode;
  readonly status?: number;
  readonly hint?: string;
  readonly graphqlErrors?: GraphQLErrorItem[];

  constructor(payload: WclfErrorPayload) {
    super(payload.message);
    this.name = "WclfError";
    this.code = payload.code;
    this.status = payload.status;
    this.hint = payload.hint;
    this.graphqlErrors = payload.graphqlErrors;
  }

  toPayload(): WclfErrorPayload {
    const out: WclfErrorPayload = {
      code: this.code,
      message: this.message,
    };
    if (this.status !== undefined) out.status = this.status;
    if (this.hint !== undefined) out.hint = this.hint;
    if (this.graphqlErrors !== undefined) out.graphqlErrors = this.graphqlErrors;
    return out;
  }
}

export function sanitizeSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      result = result.replaceAll(secret, "[REDACTED]");
    }
  }
  return result;
}

export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export function jsonOk(data: unknown): McpToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
  };
}

export function jsonError(
  err: unknown,
  secrets: readonly (string | undefined)[] = [],
): McpToolResult {
  const payload: WclfErrorPayload =
    err instanceof WclfError
      ? err.toPayload()
      : {
          code: "upstream",
          message: err instanceof Error ? err.message : String(err),
        };

  const sanitized: WclfErrorPayload = {
    code: payload.code,
    message: sanitizeSecrets(payload.message, secrets),
  };
  if (payload.status !== undefined) sanitized.status = payload.status;
  if (payload.hint !== undefined) sanitized.hint = sanitizeSecrets(payload.hint, secrets);
  if (payload.graphqlErrors !== undefined) {
    sanitized.graphqlErrors = payload.graphqlErrors.map((item) => ({
      ...item,
      message: sanitizeSecrets(item.message, secrets),
    }));
  }

  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: sanitized }) }],
  };
}
