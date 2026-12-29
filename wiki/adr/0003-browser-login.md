---
okf_version: "0.2"
type: ADR
title: "ADR 0003: Browser Login for the User Token"
status: accepted
date: 2026-12-29
---

# ADR 0003: Browser Login for the User Token

## Context

ADR 0002 ruled out embedding a local browser OAuth callback server, so a user token could only be a pre-obtained `WCL_USER_TOKEN` set before the server started. Obtaining one by hand is friction, and an expired or missing token left the agent stuck: it could only tell the user to restart the session with a new token.

A live test run on 2026-12-29 against `https://forever.warcraftlogs.com` showed the authorization code flow works with the existing API client secret: the redirect to `http://127.0.0.1:8765/callback` arrived with `code` and `state`, the exchange at `/oauth/token` returned `expires_in` of 360 days, and the returned refresh token is ignored by this server. A signed-in user needed no click and the tab closed itself in that run, but neither behaviour is guaranteed.

## Decision

This ADR supersedes the "no built-in browser login" part of ADR 0002. The memory-only tiered cache and the rest of ADR 0002 stand.

- Add `wclf_login`, the fifteenth tool and the only one not annotated read-only. It opens the Forever authorization page in the user's default browser, receives the redirect on a temporary loopback listener at `http://127.0.0.1:8765/callback` (which the user registers exactly once on their API client), checks `state`, and exchanges the code using the client credentials the server already holds.
- The call waits up to 45 seconds, then returns `pending`; the attempt stays open for 5 minutes and a later call joins it or collects its outcome.
- `Upstream` owns the active user token, its source, and its known expiry. A successful login replaces any configured token, empties the cache, and applies from the next call with no restart. A failed login returns `login_failed` and leaves the previous token unchanged.
- The token is held in memory only: never written to disk, a credential store, or environment variables, and never returned to the client. Each new server process needs a new login, and concurrently open sessions each need their own.

## Consequences

- Private and unlisted logs become reachable from a running server with no restart and no hand-copied token, at the cost of a temporary loopback listener that exists only while a login attempt is open.
- An agent can open the user's browser by calling `wclf_login` unprompted; the non-read-only annotation lets clients ask first, and the tool only ever opens Warcraft Logs' own authorization page.
- Each new session starts logged out, accepted in exchange for storing nothing. A stale configured `WCL_USER_TOKEN` keeps failing data calls in new processes until a login replaces it, so the docs recommend removing one.
