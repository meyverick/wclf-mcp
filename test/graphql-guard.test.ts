import { describe, expect, test } from "bun:test";
import { WclfError } from "../src/errors.ts";
import { guardReadOnlyGraphQL } from "../src/graphql-guard.ts";

describe("guardReadOnlyGraphQL", () => {
  test("allows valid queries and ignores mutation/subscription inside comments and strings", () => {
    const q = `
      # mutation { fake }
      query GetZone {
        worldData {
          zone(id: 3001) { name }
        }
        # "subscription { fake }"
      }
    `;
    const guarded = guardReadOnlyGraphQL(q);
    expect(guarded.query).toBe(q);

    const withString = `{ reportData { report(code: "mutation { bad }") { code } } }`;
    expect(guardReadOnlyGraphQL(withString).query).toBe(withString);
  });

  test("blocks empty, comment-only, mutation, and subscription documents", () => {
    expect(() => guardReadOnlyGraphQL("")).toThrow(WclfError);
    expect(() => guardReadOnlyGraphQL("  # only comment\n")).toThrow(WclfError);
    expect(() => guardReadOnlyGraphQL("mutation { doThing }")).toThrow(WclfError);
    expect(() => guardReadOnlyGraphQL("subscription { onEvent }")).toThrow(WclfError);
    expect(() => guardReadOnlyGraphQL("query A { x } mutation B { y }")).toThrow(WclfError);
  });

  test("injects @onlySpendUserPoints on shorthand and named queries", () => {
    const shorthand = guardReadOnlyGraphQL("{ worldData { regions { id } } }", {
      onlySpendUserPoints: true,
    });
    expect(shorthand.query).toContain("query @onlySpendUserPoints {");

    const named = guardReadOnlyGraphQL(
      "query Zones($id: Int) { worldData { zone(id: $id) { id } } }",
      {
        onlySpendUserPoints: true,
      },
    );
    expect(named.query).toContain("query Zones($id: Int) @onlySpendUserPoints {");

    // Does not duplicate if already present
    const existing = guardReadOnlyGraphQL(
      "query Z @onlySpendUserPoints { worldData { zones { id } } }",
      {
        onlySpendUserPoints: true,
      },
    );
    expect(existing.query.match(/@onlySpendUserPoints/g)).toHaveLength(1);
  });

  test("requires operation_name for multi-operation auto-injection", () => {
    const multi = "query A { a } query B { b }";
    expect(() => guardReadOnlyGraphQL(multi, { onlySpendUserPoints: true })).toThrow(WclfError);
    const targeted = guardReadOnlyGraphQL(multi, {
      operationName: "B",
      onlySpendUserPoints: true,
    });
    expect(targeted.query).toContain("query B @onlySpendUserPoints {");
  });

  test("flags rateLimitData and userData root fields as uncached", () => {
    expect(guardReadOnlyGraphQL("{ rateLimitData { limitPerHour } }").usesUncachedRoot).toBe(true);
    expect(guardReadOnlyGraphQL("{ userData { currentUser { id } } }").usesUncachedRoot).toBe(true);
    expect(guardReadOnlyGraphQL("{ worldData { zones { id } } }").usesUncachedRoot).toBe(false);
    expect(
      guardReadOnlyGraphQL("# rateLimitData\n{ worldData { zone(id: 3001) { name } } }")
        .usesUncachedRoot,
    ).toBe(false);
  });
});
