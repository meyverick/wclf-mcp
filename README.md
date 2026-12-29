> *Engineered through **precision AI orchestration** and **frontier models**, under strict **Human Architectural Direction**.*

# Warcraft Logs Forever MCP Server

A single, self-contained helper that gives AI assistants live combat-log analysis for World of Warcraft: Forever straight from Warcraft Logs — raid reports, boss fights, damage and healing tables, deaths, buffs, rankings, character parses, and guild attendance.

## Why It Matters

An assistant without real combat logs can only talk about fights in the abstract. Ask it why your raid wiped on Hyjal Summit, who missed interrupts, or how your guild's attendance looks this month, and it has nothing concrete to read. This helper connects the assistant directly to Warcraft Logs Forever so every table, death log, timeline, and ranking comes straight from actual recorded pulls.

## Key Capabilities at a Glance

- Fifteen tools in all: fourteen read-only tools designed around real raid analysis — report searches, fight breakdowns, aggregated damage/healing/death/buff tables, paginated event streams, time-series graphs, fight rankings, character parses, guild rosters and attendance, world leaderboards, and static game data — plus one sign-in tool, the only one that is not read-only.
- Sign in once in your browser and keep going: when a private or unlisted log needs your own account, the helper opens Warcraft Logs in your default browser for you to approve. The running helper uses the new sign-in straight away, with no restart, and your assistant never sees the sign-in details themselves.
- A guided escape hatch for everything else: a cached schema explorer and a read-only custom query tool let advanced assistants inspect any corner of the Warcraft Logs Forever GraphQL schema without guessing field names.
- Public and private logs on your terms: works out of the box with standard Warcraft Logs API credentials for public logs. Sign in through the browser (or supply your own optional user token) and it automatically unlocks private or unlisted reports and uses your bonus user points first. A browser sign-in is kept only while that helper is running, so each new session asks you to sign in again — nothing about your sign-in is saved to disk.
- Careful with your hourly quota: remembers static game data and finished fights in memory so repeated questions about the same raid cost zero extra points, tracks live App and Database point usage, and paces parallel requests safely.
- Installs with one command on macOS, Linux, and Windows alike, with no companion database or background service. Bun is the only prerequisite.

## Who Is This For?

- **Raiders and raid leaders** who want fast, grounded answers from their actual World of Warcraft: Forever combat logs.
- **Guild officers** reviewing attendance, roster progress, and fight execution across raids.
- **Developers** looking for a clean, well-tested example of a quota-aware, read-only GraphQL helper.

## Explore the Documentation

The wiki carries everything practical: start at the [curriculum map](wiki/index.md), follow the quick setup in [Getting Started](wiki/01-getting-started.md), browse all fifteen tools in [Guides and Workflows](wiki/02-guides-and-workflows.md), or dive into [Architecture and Internals](wiki/03-architecture-and-internals.md).

The rendered wiki is published at https://github.com/meyverick/wclf-mcp/wiki

## Data and Attribution

Combat log data comes from Warcraft Logs / Archon (RPG Logs) for World of Warcraft: Forever. This project is not affiliated with, endorsed by, or sponsored by RPG Logs, Archon, Warcraft Logs, or Blizzard Entertainment. World of Warcraft is a trademark of Blizzard Entertainment, Inc.

Support the whole tree at once via [thanks.dev](https://thanks.dev/u/gh/meyverick).
