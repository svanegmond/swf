# Release notes

## 2.1.0

**This upgrade will not load a 2.0.0 `settings.json` until you rewrite the model fields.** Replace the tree, run `npm ci`, then fix settings before start.

What breaks: `models.active`, `models.chat`, `models.activePreset`, `models.subagent`, and `presets[].config` are refused. Put models in `models.presets` (at least one flat preset) and point `team.lead.preset` and helpers at a slug. A stock `ui.json` that still has `cast`, a `pages` bar lane, or old bar/hotkey ids also fails. `theme` must be a built-in name (`default` still works). Cursor sign-in is still gone. The router is still a separate project (`SWF_EGRESS_URL` / `SWF_EGRESS_KEY`); a wrong key still stops startup (HTTP 401, 403, or 407).

What is new:

- The workspace is a team rail plus Navigator, Viewer, and Talk, with a Deck for the board of seats and helpers, cron, and a host terminal. Pulse, the conversation graph, and the old separate room/terminal views are gone; rooms and decisions live in Talk.
- Navigator can show agent-declared collections (cards, detail, actions) next to Files once you copy a module in. New integration templates: `notes`, `sessions`, and `bench`.
- With a team member present, Andon watches stuck seats and posts clues in the Team room without a model call while green. Turn it off under Settings → Safety (`team.andon.enabled: false`).
- Settings → Deploy (`followMain`) can fetch a branch (default `origin/main`), fast-forward after it sits still, and restart. Off until set; it will not touch a dirty checkout, another branch, or local commits the remote lacks.
- Each seat picks a named model preset, can override effort on a segment row, and can name a helpers preset. New presets come from the model chip. Appearance offers nine built-in themes and five typefaces; custom `.swf/themes/*.json` is not loaded.
- Settings → Run behaviour chooses what a queued follow-up does after a failed run. Cron can call an operation with no model turn; the editor shows the next three runs; the list filters by kind, seat, and last outcome; a one-shot `at` job is removed after a successful run.
- Mermaid fences render. You can edit a past prompt as a rewrite of that seat’s mainline or as a new branch, and pull a queued message back into the composer.

## 2.0.0

- Remove the Cursor model transport.
- Update model selection, settings, workspace, and team behavior.
- Run `egress-router` as a separate project. The router source and its tests are no longer in this repo, and `npm run verify` no longer looks for them.
- Treat HTTP 407 from the router as a bad `SWF_EGRESS_KEY`. Startup stops instead of booting without the router.
- Remove host-specific deployment helpers and internal eval suites. `npm test` now builds and boots a fresh factory.
- Keep generic remote MCP setup in [Integrations](integrations/README.md).
