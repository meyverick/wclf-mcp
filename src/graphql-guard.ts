import { WclfError } from "./errors.ts";

export interface GuardedQuery {
  query: string;
  operationName?: string;
  usesUncachedRoot: boolean;
}

const UNCACHED_ROOT_PATTERN = /\b(rateLimitData|userData)\b/;

interface TopLevelOp {
  kind: "query" | "mutation" | "subscription" | "shorthand";
  name?: string;
  /** Index right after operation header (before `{`), or index of `{` for shorthand. */
  headerEnd: number;
  /** Index of the keyword or `{` in the original query string. */
  start: number;
}

function isIdentChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[A-Za-z0-9_]/.test(ch);
}

/**
 * Strips GraphQL comments (#...\n) and string/block-string literals while preserving
 * exact character indices (replacing skipped content with spaces).
 */
export function stripCommentsAndStrings(source: string): string {
  const chars = source.split("");
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    if (ch === "#") {
      while (i < len && source[i] !== "\n") {
        chars[i] = " ";
        i += 1;
      }
      continue;
    }
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      // Block string
      chars[i] = " ";
      chars[i + 1] = " ";
      chars[i + 2] = " ";
      i += 3;
      while (i < len) {
        if (
          source[i] === "\\" &&
          source[i + 1] === '"' &&
          source[i + 2] === '"' &&
          source[i + 3] === '"'
        ) {
          chars[i] = " ";
          chars[i + 1] = " ";
          chars[i + 2] = " ";
          chars[i + 3] = " ";
          i += 4;
          continue;
        }
        if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          chars[i] = " ";
          chars[i + 1] = " ";
          chars[i + 2] = " ";
          i += 3;
          break;
        }
        if (chars[i] !== "\n") chars[i] = " ";
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      chars[i] = " ";
      i += 1;
      while (i < len) {
        const c = source[i];
        chars[i] = c === "\n" ? "\n" : " ";
        i += 1;
        if (c === "\\") {
          if (i < len) {
            chars[i] = source[i] === "\n" ? "\n" : " ";
            i += 1;
          }
          continue;
        }
        if (c === '"') break;
      }
      continue;
    }
    i += 1;
  }
  return chars.join("");
}

function readWord(text: string, start: number): { word: string; end: number } {
  let end = start;
  while (end < text.length && isIdentChar(text[end])) {
    end += 1;
  }
  return { word: text.slice(start, end), end };
}

function skipWs(text: string, start: number): number {
  let i = start;
  while (
    i < text.length &&
    (text[i] === " " || text[i] === "\t" || text[i] === "\r" || text[i] === "\n" || text[i] === ",")
  ) {
    i += 1;
  }
  return i;
}

function scanTopLevelOperations(cleaned: string): TopLevelOp[] {
  const ops: TopLevelOp[] = [];
  let depth = 0;
  let i = 0;
  const len = cleaned.length;

  while (i < len) {
    const ch = cleaned[i];
    if (depth === 0) {
      if (ch === "{") {
        ops.push({ kind: "shorthand", start: i, headerEnd: i });
        depth = 1;
        i += 1;
        continue;
      }
      if (isIdentChar(ch)) {
        const { word, end } = readWord(cleaned, i);
        if (word === "query" || word === "mutation" || word === "subscription") {
          let cursor = skipWs(cleaned, end);
          let name: string | undefined;
          if (isIdentChar(cleaned[cursor])) {
            const nameTok = readWord(cleaned, cursor);
            name = nameTok.word;
            cursor = skipWs(cleaned, nameTok.end);
          }
          // Advance past variable definitions (...) and directives until '{'
          let parenDepth = 0;
          while (cursor < len) {
            const c = cleaned[cursor];
            if (c === "(") parenDepth += 1;
            else if (c === ")") parenDepth = Math.max(0, parenDepth - 1);
            else if (c === "{" && parenDepth === 0) break;
            cursor += 1;
          }
          ops.push({ kind: word, name, start: i, headerEnd: cursor });
          if (cleaned[cursor] === "{") {
            depth = 1;
            i = cursor + 1;
            continue;
          }
          i = cursor;
          continue;
        }
        i = end;
        continue;
      }
    } else {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    i += 1;
  }
  return ops;
}

/**
 * Validates that a raw GraphQL document is non-empty and strictly read-only
 * (no mutation or subscription operations), and optionally attaches @onlySpendUserPoints.
 */
export function guardReadOnlyGraphQL(
  rawQuery: string,
  options: { operationName?: string; onlySpendUserPoints?: boolean } = {},
): GuardedQuery {
  if (typeof rawQuery !== "string" || rawQuery.trim().length === 0) {
    throw new WclfError({
      code: "validation",
      message: "GraphQL query must be a non-empty string.",
    });
  }

  const cleaned = stripCommentsAndStrings(rawQuery);
  if (cleaned.trim().length === 0) {
    throw new WclfError({
      code: "validation",
      message: "GraphQL query contains only comments or whitespace.",
    });
  }

  const ops = scanTopLevelOperations(cleaned);
  for (const op of ops) {
    if (op.kind === "mutation" || op.kind === "subscription") {
      throw new WclfError({
        code: "validation",
        message: `Only read-only GraphQL queries are permitted; '${op.kind}' operations are blocked.`,
      });
    }
  }

  if (ops.length === 0) {
    throw new WclfError({
      code: "validation",
      message: "GraphQL document does not contain a valid query operation.",
    });
  }

  let query = rawQuery;
  if (options.onlySpendUserPoints) {
    let targetOp: TopLevelOp | undefined;
    if (options.operationName) {
      targetOp = ops.find((op) => op.name === options.operationName);
      if (!targetOp) {
        throw new WclfError({
          code: "validation",
          message: `Operation '${options.operationName}' was not found in the GraphQL document.`,
        });
      }
    } else if (ops.length === 1) {
      targetOp = ops[0];
    } else {
      // Check if user already placed the directive explicitly
      if (!cleaned.includes("@onlySpendUserPoints")) {
        throw new WclfError({
          code: "validation",
          message:
            "Specify operation_name or place @onlySpendUserPoints directly in multi-operation GraphQL documents.",
        });
      }
    }

    if (targetOp) {
      const headerSlice = cleaned.slice(targetOp.start, targetOp.headerEnd);
      if (!headerSlice.includes("@onlySpendUserPoints")) {
        if (targetOp.kind === "shorthand") {
          query = `${rawQuery.slice(0, targetOp.start)}query @onlySpendUserPoints ${rawQuery.slice(targetOp.start)}`;
        } else {
          query = `${rawQuery.slice(0, targetOp.headerEnd)}@onlySpendUserPoints ${rawQuery.slice(targetOp.headerEnd)}`;
        }
      }
    }
  }

  return {
    query,
    ...(options.operationName ? { operationName: options.operationName } : {}),
    usesUncachedRoot: UNCACHED_ROOT_PATTERN.test(cleaned),
  };
}
