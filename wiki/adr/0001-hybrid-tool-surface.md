---
okf_version: "0.2"
type: ADR
title: "ADR 0001: Hybrid 14-Tool Surface"
status: accepted
date: 2026-12-21
---

# ADR 0001: Hybrid 14-Tool Surface

## Context

Warcraft Logs v2 exposes a deep GraphQL schema (99 types on Forever). Pure raw GraphQL forces LLMs to guess field names and spend unnecessary Database points; pure curated tools cannot cover every specialized query shape.

## Decision

Expose 12 curated domain tools covering reports, fights, tables, events, graphs, rankings, characters, guilds, world data, game data, and users, paired with `wclf_schema` (cached introspection lookup) and `wclf_graphql` (zero-dependency read-only escape hatch).

## Consequences

- Common raid-analysis tasks are single-call, strongly validated, and quota-safe.
- Advanced queries remain fully accessible without bloating the tool count.
- `graphql` AST package is avoided, preserving the minimal `@modelcontextprotocol/sdk` + `zod` runtime dependency footprint.
