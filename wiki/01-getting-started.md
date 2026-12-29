---
okf_version: "0.2"
type: WikiPage
title: "Getting Started"
tier: beginner
generated: { by: "agent/antigravity", at: 2026-12-21T00:00:00Z }
status: stable
stale_after: 2027-12-21
---

# Getting Started

## Prerequisites

- **Bun** `>= 1.1.0`
- A **Warcraft Logs Forever API client** (`WCL_CLIENT_ID` and `WCL_CLIENT_SECRET`) created at https://forever.warcraftlogs.com/api/clients/

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `WCL_CLIENT_ID` | Yes | OAuth client ID (`--client-id` overrides) |
| `WCL_CLIENT_SECRET` | Yes | OAuth client secret (`--client-secret` overrides) |
| `WCL_USER_TOKEN` | No | Pre-obtained OAuth user access token for private/unlisted logs and bonus User Points (`--user-token` overrides). Optional alternative: sign in with `wclf_login` instead (see below) |

Prefer environment variables over CLI flags so secrets never appear in process listings.

If an old `WCL_USER_TOKEN` has gone stale, remove it rather than leaving it set: while it is set, data calls keep failing with that rejected token until a `wclf_login` succeeds, in every new server process. Removing it lets calls fall back to the public client endpoint, and `wclf_login` can then supply a fresh user token for the running server.

## One-Time Browser Login Setup

Browser login (`wclf_login`) is optional — you only need it for private/unlisted logs, your own profile, or bonus User Points. Before first use, register exactly this redirect URI on your Warcraft Logs Forever API client at https://forever.warcraftlogs.com/api/clients/:

`http://127.0.0.1:8765/callback`

Register that exact address, not a variant: without it, Warcraft Logs shows an error page in the browser and no redirect comes back, so the login stays pending. After that one-time registration, ask your assistant to call `wclf_login`: it opens your default browser at a local start page that forwards straight to the Forever authorization page, you authorize there, and the already-running server uses the new token immediately — no restart. In one live run on 2026-12-29 a signed-in user needed no click and the tab closed itself, but neither is guaranteed; the completion page says it can be closed either way.

The token from a browser login is kept in memory only and is never written to disk or returned to the assistant. Each new server process needs a new login, and sessions opened at once each need their own sign-in. If the login takes longer than the tool call waits, the call returns `status: "pending"`; calling `wclf_login` again checks the same attempt (which lasts 5 minutes) — see [Guides and Workflows](02-guides-and-workflows.md).

## MCP Client Configuration

```json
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
```

## Quick Verification

Ask your assistant to call `wclf_status` with `live: true`. You should see `host: "https://forever.warcraftlogs.com"`, your active endpoint (`/api/v2/client` or `/api/v2/user`), and live hourly point counters (`limitPerHour`, `databaseLimitPerHour`). `wclf_status` also reports where the user token came from (`user_token_source`: `configured`, `login`, or `null`), when it expires if known (`user_token_expires_at`), and whether a browser login is waiting (`login_pending`) — never a token value.
