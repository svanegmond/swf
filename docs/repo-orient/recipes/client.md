# Recipes: views, surface blocks, transcript, hotkeys and bars

"Reload" means the loop in `self-edit.md`. The agent cannot see the page: prove the data, then ask the human about the look.

- **RC-1** Every repository path and code name in backticks in this file exists in the tree.
- **RC-2** The client never reloads itself. After a reload the open tab keeps the old bundle until the human refreshes it.
- **RC-3** Only `surface_push` pushes a focus, and only for the Agent surface view or a saved surface file. No tool opens any other view.

## Focus view
- Want: a new screen in the center panel.
- Read first: `client/src/views/cron/CronView.tsx`; `client/src/focus/view-registry.ts`; `server/extensions/agent-surface.ts`; `server/app.ts`; commit 8b485b4.
- Edit: `client/src/views/<id>/<Name>View.tsx`: a component with no props that reads `useConfig`, `useTopic`, `useConv` or `store.rpc`, and exports `<NAME>_VIEW = defineView({ id, castLabel, title, Component })` (`defineView` is in `client/src/focus/model.ts`). Add `<NAME>_VIEW` to the `VIEWS` map literal in `client/src/focus/view-registry.ts`; there is no other registration step. A view-local test; the new id in `client/src/focus/view-registry.test.ts`. Pin it with `config_set` ui `cast` to the list plus `<id>`.
- **RC-4** Agent-side opening needs a built-in operation that calls `pushFocus({ kind: "view", id })` through `ControlDeps` in `server/extensions/factory-control.ts`. `server/app.ts` sends `FOCUS_TOPIC`; `parseFocusPush` and `store.select` in `client/src/store.ts` accept view ids. Registration and a `cast` pin alone do not add an agent action.
- Prove: `npm run verify`; reload; the human refreshes; the `[data-cast="<id>"]` button opens it; the tool emits a focus push for that id.
- Do not: list a view anywhere but the `VIEWS` map in `view-registry.ts`, or give `resolve-focus.tsx`'s `view` case a per-id branch (its `switch` is over the closed `FocusSelection["kind"]` union; a stray `case` naming a view id is a `npm run typecheck` TS2678 error); add an action with no agent tool. Try a surface document first (`AGENTS.md` Implementation constraints).
- Tier: 2; the pin is 0.
- For: mint, maintainer.
- Exemplar: commit 8b485b4 (`conversation-graph`).

## Surface block kind
- Want: `surface_push` accepts and renders a new block `kind`.
- Read first: `SurfaceLeaf` and `parseLeaf` in `shared/protocol.ts`; `client/src/views/agent-surface/SurfaceDocument.tsx`; commit 00f6e2f.
- Edit: `shared/protocol.ts`: the kind in `SURFACE_INPUT_KINDS`, a `SurfaceLeaf` member, a `SURFACE_KIND_HELP` entry, a strict `parseLeaf` branch using `hasOnly`. `server/extensions/agent-surface.ts`: any new field name in `blockFields`; the kind enum and the tool description derive from the protocol. `SurfaceDocument.tsx`: a case in `LeafView`, whose `never` default fails typecheck without it. Styles in `client/src/styles.css`. Tests: `test/agent-surface.test.ts`, `client/src/views/agent-surface/surface-document.test.ts`.
- Prove: `npm run verify`; reload; `surface_push` with the kind returns `ok`; again with `path`, since a saved file renders through the same component; the human looks.
- Do not: add a view per kind (`AGENTS.md` Implementation constraints); nest sections; accept extra keys on a new kind; add a block the agent cannot fill.
- **RC-5** All kinds share one tool input schema through `blockFields`. A new kind cannot reuse a field name with a different shape. `rows` always takes `{ label, value }` objects, including in section leaves. Use a new field name for a different shape.
- Tier: 2.
- For: mint, maintainer.
- Exemplar: commit 00f6e2f.

## Transcript entry kind and tool-call rendering
- Want: a card for a custom transcript entry, or a better row for one tool's calls.
- Read first: `client/src/transcript/entry-kinds.tsx`; `client/src/transcript/kinds/swf-kinds.tsx`; `ToolCall` in `client/src/transcript/transcript-view.tsx`.
- Edit: The registry keys on entry `kind`, never on tool name. Entry: append it in a commit with `tx.appendEntry(conversationId, { kind: "swf.<x>", data })`, as `server/extensions/cron.ts` does for `swf.cron-skip`, or from a module through `host.root.submit` with `entry`. Then `registerEntryKind("swf.<x>", ({ entry }) => …)` in `registerSwfEntryKinds`, with `data-entry={entry.id}` on the root element. An unregistered kind renders nothing. Tool row: every tool shares one `ToolCall`. Its preview is the first argument named in `TOOL_PRIMARY` (`client/src/transcript/render-shared.tsx`); `api.output()` streams into the row; `details.conversationId` in the result nests a child transcript. A card for one tool means a branch in `ToolCall`, or emitting an entry.
- Prove: `npm test`; reload; trigger it; read the entry back with `TestClient`; the human confirms the card.
- Do not: put `registerEntryKind` or `case "swf.` in `client/src/transcript/Transcript.tsx`; set an inline `fontSize` (the typography rules are in `docs/typography.md`; use the `--fs-*` ladder in `client/src/styles.css`).
- Tier: 2 for the card; a module can emit the entry at tier 1.
- For: mint, maintainer.
- Exemplar: commit 2c2bafb (cron result entry).

## Hotkey or bar piece
- Want: a new keyboard action or a new bar button.
- Read first: `client/src/hotkeys.ts`; `client/src/bars.tsx`; commit 69c2c08.
- Edit: Rebind or reorder: `config_set` ui `hotkeys.<id>` or `bars.<lane>`, no source edit. New hotkey: a row in `ACTIONS`, a `case` in the action switch in `client/src/App.tsx`, the id in the `hotkeys` description of `UiSchema` (`server/config.ts`). New piece: an entry in `PIECES`, in `DEFAULT_BARS` if it shows by default, the id in the `bars` description of `UiSchema`.
- Prove: `npm run verify`; reload; `config_describe` ui names the id; the human refreshes and uses it.
- Do not: hardcode a bar-piece list instead of importing `BAR_PIECE_IDS` from `shared/ui-ids.ts` into `server/config.ts`'s `oneOf(BAR_PIECE_IDS)`; wire an action the agent has no tool for (`VISION.md` Boundaries).
- Tier: 0 rebind; 2 new.
- For: mint, mount, downstream (rebind); mint, maintainer (new).
- Exemplar: commit 69c2c08 (`new-session` and `compact` pieces).
