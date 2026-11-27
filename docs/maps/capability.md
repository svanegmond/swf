# Capability map

What can the factory do today, and what shape must it take for each project we are building with it? Seven axes run outward from the core. Today's shape is filled in. Each destination draws the outline a project needs. The distance between them is the climb.

Projects motivate growth; a capability counts when a project has used it. Beads with no destination are drawn off the map.

`scripts/maps/capability.py` parses the tables below by their headings. Keep their columns.

## Axes

Outward means a broader useful capability, not more features or more permission. Rung 1 is nearest the core.

| Axis | Question | 1 | 2 | 3 | 4 |
|---|---|---|---|---|---|
| Senses | What does it take in? | material it is given | connected systems it reads | changes and freshness it notices | one coherent picture across sources |
| Expression | How does it answer? | replies | persistent artifacts | inspectable working views | shared records people and agent both change |
| Initiative | Who starts the work? | asked | schedules and events | bounded standing duties | adapts within its remit, escalates exceptions |
| Reach | Where does it reach people? | the open browser tab | across devices | with no client open | device-local interactions |
| Company | Who is in the work? | one operator | operator and agent on a shared object | several identified people | shared work with explicit boundaries |
| Authority | What may it do? | read and explain | prepare proposed effects | carry out specifically authorized effects | act within standing, bounded permission |
| Self-change | How does it grow? | configuration | tools and integrations | its own software | rehearsed, verified, recoverable changes |

Voice, cameras, game state, phones and Apple devices are routes along these axes, not rungs. Reading game state is Senses 2; it does not wait for a microphone.

## Levels

Each rung on each axis carries one level. The filled shape reaches the outermost rung that is at least **exists**.

- **exists**: built and tested in this repository.
- **demonstrated**: shown working end to end on a running factory, by an acceptance drill or a project, recorded in the devlog.
- **reliable**: a project relied on it repeatedly, or a recovery worked, recorded in the devlog.

## Today

Rungs not listed have nothing. Evidence names tests, commits or beads; a level above exists needs a devlog row. No project has relied on swf yet, so no rung is reliable; game-diagnose and hub-briefing are the first projects that can raise them.

| Axis | Rung | Level | Evidence |
|---|---|---|---|
| Senses | 1 | demonstrated | chat text and image attachments: drills retired (devlog:2026-11-16T06:04:32Z, devlog:2026-11-16T06:08:58Z) |
| Senses | 2 | exists | remote MCP rows: `integrations/mcp.mjs`, `test/remote-mcp.test.ts`; Google data moves to Personal Hub (ph-91r) |
| Senses | 3 | exists | cron preconditions wake the agent on change: `test/cron-precondition.test.ts` |
| Expression | 1 | demonstrated | the transcript: drill retired (devlog:2026-11-16T06:04:32Z) |
| Expression | 2 | demonstrated | pages and saved surface files: drill retired (devlog:2026-11-16T06:23:36Z) |
| Expression | 3 | demonstrated | Surface, Terminal, Conversations and Cron views: drills retired (devlog:2026-11-16T06:23:36Z, devlog:2026-11-16T06:08:58Z); Pulse lists no tool rows (swf-94j) |
| Expression | 4 | demonstrated | the agent appends to a page the person created; settings change from the UI: drills retired (devlog:2026-11-16T06:23:36Z, devlog:2026-11-16T06:11:27Z); surfaces stay display-only |
| Initiative | 1 | demonstrated | a submitted prompt starts a run: drill retired (devlog:2026-11-16T06:04:32Z); Stop and send now never answers (swf-dzz) |
| Initiative | 2 | demonstrated | a cron job runs, and a scheduled job is skipped by its precondition: drills retired (devlog:2026-11-16T06:11:27Z recorded the run when the case lived in a drill since retired) |
| Reach | 1 | demonstrated | the web client: drills retired (devlog:2026-11-16T06:04:32Z, devlog:2026-11-16T06:37:35Z) |
| Company | 1 | demonstrated | one root conversation: drill retired (devlog:2026-11-16T06:08:58Z) |
| Company | 2 | demonstrated | person and agent edit the same page: drill retired (devlog:2026-11-16T06:23:36Z) |
| Authority | 1 | demonstrated | the agent reads the workspace and answers: drill retired (devlog:2026-11-16T06:23:36Z) |
| Authority | 2 | demonstrated | a browser_open call held for Approve or Deny; Deny returns nothing: drill retired (devlog:2026-11-16T13:53:22Z) |
| Authority | 3 | demonstrated | the approved call runs and returns the page: drill retired (devlog:2026-11-16T13:53:22Z) |
| Self-change | 1 | demonstrated | settings, theme, interface and maxTurns changed on a running factory: drills retired (devlog:2026-11-16T06:11:27Z, devlog:2026-11-16T06:37:35Z) |
| Self-change | 2 | exists | harness modules and MCP rows: `test/harness-engineering.test.ts` |
| Self-change | 3 | demonstrated | the self-edit protocol on a running factory, with the reload gate, reload survival, a refused broken edit and manual doctor restoring `swf-good`: drill retired (devlog:2026-11-17T20:49:55Z); gate tests: `test/reload-gate.test.ts`; a boot crash still needs a human (`npm run doctor`, SE-15); approval-gated self-edit is untested (swf-g57) |

## Destinations

A destination is an experience a project needs. Its row gives the rung it needs on each axis. Its roadmap bead lives in swf and points at the project's own beads.

| Destination | Project | Senses | Expression | Initiative | Reach | Company | Authority | Self-change | Roadmap bead |
|---|---|---|---|---|---|---|---|---|---|
| game-diagnose | ficsit-unlimiter | 2 | 3 | 1 | 1 | 2 | 1 | 2 | swf-ii4 |
| hub-briefing | personal-hub | 3 | 3 | 2 | 1 | 1 | 1 | 2 | swf-6f9 |

- **game-diagnose**: see and diagnose my factory. The companion reads a real save through the mod's MCP and draws a map that locates a problem and explains it.
- **hub-briefing**: a briefing ready before the meeting. A cited, honest briefing appears in Focus before a real meeting, with no prompt.

Further out, with no outline yet: the briefing reaching a phone (Reach 3), proposed builds reviewed beside the game (Expression 4, Authority 2), a standing foreman that keeps duties (Initiative 3, Authority 4). One becomes a destination when a project starts needing it.

## How beads join the map

- **On route**: label `usecase:<destination>`. Add `axis:<axis>` for each axis the bead moves.
- **Upkeep**: label `upkeep`. Defects and reliability work on capability that already exists; it strengthens levels, not shape.
- **Off track**: every open bead with neither label. The map lists them outside the axes.
- **Pointers**: a swf bead names project beads in its external ref as `bd:<repo>:<id>`, comma-separated. `<repo>` is the directory under `~/src`. The generator reads their live status from that repository; nothing is copied.
