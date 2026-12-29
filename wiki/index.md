---
okf_version: "0.2"
type: WikiIndex
title: "wclf-mcp Wiki"
tier: index
generated: { by: "agent/antigravity", at: 2026-12-21T00:00:00Z }
status: stable
stale_after: 2027-12-21
---

# wclf-mcp Wiki

Complete documentation for the Warcraft Logs Forever MCP server (`wclf-mcp`, binary `wclf`).

## Curriculum Map

1. [Getting Started](01-getting-started.md) — create an API client, configure `WCL_CLIENT_ID` / `WCL_CLIENT_SECRET`, and launch `wclf-mcp` in your MCP client.
2. [Guides and Workflows](02-guides-and-workflows.md) — full 15-tool reference (including browser login), Forever ruleset servers, optional user tokens for private logs, and hourly quota best practices.
3. [Architecture and Internals](03-architecture-and-internals.md) — request pipeline, volatility-tiered memory cache, concurrency governor, read-only GraphQL guard, and error model.
4. [Mastery and Extension](04-mastery-and-extension.md) — local development commands, six-slot gate, live verification, failure matrix, and release flow.

## Architecture Decision Records

- [ADR 0001: Hybrid 14-Tool Surface](adr/0001-hybrid-tool-surface.md)
- [ADR 0002: Memory-Only Tiered Cache and Optional User Token](adr/0002-memory-only-tiered-cache-and-optional-user-token.md)
- [ADR 0003: Browser Login for the User Token](adr/0003-browser-login.md)
