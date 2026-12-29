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

A live test run on 2026-12-29 against `https://forever.warcraftlogs.com` showed the authorization code flow works with the existing API client secret: the redirect to `http://127.0.0.1:8765/callback` arrived with `code` and `state`, the exchange at `/oauth/token` returned `expires_in` of 360 days, and the returned refresh token is ignored by this server. A signed-in user needed no click and the tab closed itself in that run, but neither behaviour is guaranteed. A second live run with the user signed out showed Warcraft Logs dropping the authorization request after sign-in (the home page instead of a return), and opening the same authorization URL again completing the same attempt.

## Decision

This ADR supersedes the "no built-in browser login" part of ADR 0002. The memory-only tiered cache and the rest of ADR 0002 stand.

- Add `wclf_login`, the fifteenth tool and the only one not annotated read-only. It opens a local start page (`http://127.0.0.1:8765/start`) in the user's default browser, carrying an unguessable per-attempt key in that URL (a request to `/start` with a missing or wrong key gets an HTTP error carrying no authorization URL or `state`, and does not count as the tab loading), which forwards to the Forever authorization page, receives the redirect on a temporary loopback listener at `http://127.0.0.1:8765/callback` (which the user registers exactly once on their API client; the registered redirect URI is unchanged), checks `state`, and exchanges the code using the client credentials the server already holds.
- Because the browser now loads the local start page first, the server knows when the tab exists, so the call waits up to 15 seconds for the tab to load the start page, then up to 5 seconds for the redirect, then returns `pending` (with a note to call again only after the user answers, since each later call opens a tab); the attempt stays open for 5 minutes. If the redirect has arrived and the token exchange is still running after those 5 seconds, the call waits for the exchange to finish and returns its outcome instead of `pending`. The wait is deliberately short: while a tool call waits, the assistant cannot hear the user, and in the first build the user had to interrupt the agent to say they had signed in. Signed-in users still finish in one call, even if the browser is slow to load the start page. A tab that never loads the start page within 15 seconds gets a `pending` result noting that it does not seem to have opened and that the user needs the `authorization_url`, and a cancelled call stops counting as waiting so the next call can reopen the tab. A call made while another is still waiting joins it without a new tab, a call made after a `pending` result while the attempt is open and no redirect has arrived reopens the browser via the local start page (forwarding to the same authorization URL and `state`), and an outcome that arrived between calls is returned once without opening a tab; after expiry a new attempt starts. Reopening is needed because a signed-out user who signs in is shown the Warcraft Logs home page instead of being returned, so the first tab never reaches the callback — calling again finishes the same attempt with no link to copy.
- `Upstream` owns the active user token, its source, and its known expiry. A successful login replaces any configured token, empties the cache, and applies from the next call with no restart. A failed login returns `login_failed` and leaves the previous token unchanged.
- The token is held in memory only: never written to disk, a credential store, or environment variables, and never returned to the client. Each new server process needs a new login, and concurrently open sessions each need their own.

## Consequences

- Private and unlisted logs become reachable from a running server with no restart and no hand-copied token, at the cost of a temporary loopback listener that exists only while a login attempt is open.
- An agent can open the user's browser by calling `wclf_login` unprompted; the non-read-only annotation lets clients ask first, and the tool only ever opens Warcraft Logs' own authorization page.
- Each new session starts logged out, accepted in exchange for storing nothing. A stale configured `WCL_USER_TOKEN` keeps failing data calls in new processes until a login replaces it, so the docs recommend removing one.
