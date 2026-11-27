# swf: how this factory grows

For an agent about to change this factory: read [VISION.md](../../VISION.md) for product direction and [AGENTS.md](../../AGENTS.md) for implementation constraints, then find the goal under Recipes. Source wins. Fact ids have proof in `proof/`.

## Readers

- **RT-1** Mint (`npm run mint`): the workspace is a copy of the swf checkout with its own git repo. This map is in the workspace and every tier is yours.
- **RT-2** Mount (`npm run init`): the workspace holds `pages/`, `.swf/`, `SYSTEM_PROMPT.md` and `harness_engineering/`. Platform source, `client/dist`, the supervisor's git, `swf-good` and doctor belong to the install (`CODE_ROOT`). Tiers 0 and 1 are yours. Tier 2 edits the install and changes every mount of it. `write` and `edit` reach only the workspace, the cwd (`settings.cwd`) and the temp dir; `read` may also reach the install; `bash` reaches everything.
- Downstream app builder: pins an swf commit and reads this map at that commit. Tiers 0 and 1 work as in a mount. A tier 2 change is a change to swf.
- Maintainer in this checkout: everything here, plus `maintainer.md`.
- **RT-3** Nothing loads this map into the agent's context; the base prompt points here. The `factory` section (`server/extensions/factory.ts`) is the install's base (`base.md`, then `mint.md` or `mount.md`, by `workspaceBase`), the agent's system prompt (the workspace's `SYSTEM_PROMPT.md` for Lead, `.swf/agents/<handle>/SYSTEM_PROMPT.md` for a member), snippets, pinned skills (`pinnedSkills`, read from `skillsDir`), then the `AGENTS.md` must-know block (`projectFacts`; workspace root and a differing `settings.cwd`; a pointer line if no block). The `factory` extension also adds the shipped `branch.md` section on branches only. The `pages` extension adds `server/prompt/pages.md`. While the roster has a member, the `team` extension adds `team.md`, `lead.md` (Lead only), `conversation.md` and `identity.md` from `server/prompt/`, each overridden by `.swf/prompts/<name>.md` when present. `member.md` is not a section: it is the shipped `SYSTEM_PROMPT.md` a new member starts with and the text Reset restores (`server/prompts.ts`, `server/settings-watcher.ts`). Every file in `server/prompt/` is one of base, mint, mount, pages, team, lead, conversation, identity, member or branch. With a remote MCP row, the `mcp` module adds one `mcp` section: per row, the server's `serverInfo.description` and `instructions` from its initialize handshake, capped at 6000 characters.

## Seam tiers

Pick the lowest tier that works.

| Tier | How | Can add | Cannot add |
|---|---|---|---|
| 0 live | a tool call or a file drop, no source edit | pages (`pages_*`); surface documents (`surface_push`); settings, cron jobs, themes, `ui.json` nav, bars, hotkey rebinds and `cast` pins (`config_set`); prompt snippets (`snippets_set`); pinned skills (`config_set` settings `pinnedSkills`, from the library at `skillsDir`); extension switches | a tool, a route, a view, a block kind, any new UI element |
| 1 instance | one file in `harness_engineering/`, then `factory_reload` | operations, hooks, tasks, durable documents, `/x/` routes, module settings, inputs and entries into the root conversation | anything the browser renders, a push to the browser, a change to a built-in |
| 2 platform | edit `server/`, `shared/`, `client/`, then `factory_reload` | the rest | a direction rejected by `VISION.md` or an implementation that violates `AGENTS.md` |

- **RT-4** A tier 1 module is a `.ts`, `.mjs` or `.js` file directly in `harness_engineering/`, not named `_*` or `*.test.*`. Its default export is `(sdk) => ({ name, title?, description?, extension, extra?, settings? })`. `name` matches `^[a-z][a-z0-9_-]{0,40}$`, is not taken, and equals `extension.name`. Modules load once, at boot; `server/harness-check.ts` dry-loads them in a throwaway process.
- **RT-5** A module that throws while loading is skipped and adds no operation. Its error shows only in `harness_list`, server stdout, and the rerun `factory_reload` answer.
- **RT-6** `integrations/*.mjs` are templates. `npm run integrations -- <name>` copies one, with the `_*` helpers, into `harness_engineering/`. Nothing loads them in place.

## Tier 1 host API

- **RT-7** `sdk` has exactly these members, plus `workspace` (the workspace path) and `host`:
- `defineExtension`: `integrations/audit.mjs`
- `defineTool`: `integrations/mcp.mjs`
- `mail.compose`: raw RFC 822 bytes from nodemailer, attachments included. `integrations/gmail.mjs`
- `defineTask`, `GenerationTask`, `hook`, `runEndTask`: `integrations/receipts.mjs`
- `defineDoc`: built-in only, `server/extensions/cron.ts`
- `section`: `integrations/mcp.mjs`
- `ToolResultEntry`, `createToolSearchExtension`: no exemplar in the tree
- `schema` (`obj str num int bool opt oneOf arr map unknown model modelList`): `integrations/mcp.mjs`
- `remoteMcp` (`settingsSchema parseServers headerValues open denied`): `integrations/mcp.mjs`
- **RT-8** `sdk.host` (`HostApi`) has exactly these members and is always defined by the module loader.
- `root`: the root conversation; `host.root.submit(input, host.context)`. `integrations/alertmanager.mjs`
- `context`: the background context every host call takes. `integrations/alertmanager.mjs`
- `harness`: `commit`, `snapshot`, `observeCommits`. `integrations/audit.mjs`
- `store`: the config store; `store.settings().extensionSettings` reads, `store.apply("settings", "set", "extensionSettings.<name>.<key>", value)` writes (there is no `store.update`). A module persists its own refreshed tokens this way, never through the agent. `integrations/mcp.mjs` reads
- `paths`: every path in `server/paths.ts`. `integrations/audit.mjs`
- `captures.add({ name, match, saveTo?, while? })`, `captures.take(name)`: lift a credential out of what the human types before it is stored (`[captured: name]` in the transcript); `saveTo` writes a settings key, otherwise `take` returns it once. Locked by `test/input-captures.test.ts`. No shipped integration uses it now that Gmail and Drive go through the egress router (`integrations/_google.mjs`) instead of factory-held OAuth.
- `files.read(path)`, `files.write(path, bytes)`, `files.maxBytes`: workspace files, 5 MB a call, never `.swf/` or `.git/`, no escape through symlinks. `integrations/gmail.mjs`, `integrations/drive.mjs`; locked by `test/host-files.test.ts`.
- `route(method, path, handler)`: exact-match HTTP route under `/x/`. `integrations/alertmanager.mjs`
- `operation(row)`: a tool of the module's extension and a browser method under one `noun_verb` name. `integrations/mcp.mjs`. A browser caller of a shipped module's operation names it in `INTEGRATION_OPERATION_NAMES` (`shared/operation-names.ts`), as Settings, Tools does for `mcp_connect`.
- `onReport(listener)`: every pi-durable report. No module uses it.
- `onClose(listener)`: shutdown hook. `integrations/mcp.mjs`
- `env`: the host environment, secrets included. `integrations/alertmanager.mjs`
- `credentials.read(name)`, `credentials.write(name, value)`: named secrets in the factory's credentials file (`SWF_CREDENTIALS_FILE`), stored as `swf:<name>` beside provider logins, never in settings or the workspace. `integrations/mcp.mjs`; locked by `test/remote-mcp.test.ts`.
- **RT-9** Each exemplar file named above uses the member it is listed for.

## Recipes

<!-- gen: recipes cmd: builtin:recipes -->
| Want | Tier | Go to |
|---|---|---|
| a new screen in the center panel. | 2; the pin is 0. | [recipes/client.md#focus-view](recipes/client.md#focus-view) |
| `surface_push` accepts and renders a new block `kind`. | 2. | [recipes/client.md#surface-block-kind](recipes/client.md#surface-block-kind) |
| a card for a custom transcript entry, or a better row for one tool's calls. | 2 for the card; a module can emit the entry at tier 1. | [recipes/client.md#transcript-entry-kind-and-tool-call-rendering](recipes/client.md#transcript-entry-kind-and-tool-call-rendering) |
| a new keyboard action or a new bar button. | 0 rebind; 2 new. | [recipes/client.md#hotkey-or-bar-piece](recipes/client.md#hotkey-or-bar-piece) |
| a tool the agent calls and the browser calls by the same name. | 1 module; 2 built-in. | [recipes/server.md#agent-tool-or-browser-method](recipes/server.md#agent-tool-or-browser-method) |
| a new key in `.swf/settings.json` or `.swf/ui.json`. | 2. | [recipes/server.md#settings-field](recipes/server.md#settings-field) |
| switch an extension off and on, or give a module its own settings. | 0 switch; 1 module settings; 2 built-in. | [recipes/server.md#extension-switch-and-module-settings](recipes/server.md#extension-switch-and-module-settings) |
| a scheduled prompt, or a new field on cron jobs. | 0 job; 2 field. | [recipes/server.md#cron-job-shape](recipes/server.md#cron-job-shape) |
| a new upstream service the router reaches for an egressor, and, when it serves models, a provider the factory offers. | 2. | [recipes/server.md#egress-service](recipes/server.md#egress-service) |
| an outside HTTP call starts or queues a run. | 1. | [recipes/wire.md#x-ingress-that-submits-to-the-root](recipes/wire.md#x-ingress-that-submits-to-the-root) |
| the server tells every open browser something new. | 2. | [recipes/wire.md#ws-push-topic](recipes/wire.md#ws-push-topic) |
| tools from a remote MCP server, `<name>-tools_search`, `<name>-tools_describe` and `<name>-tools_call`, with the server's own `instructions` in the `mcp` prompt section. | 1 for the copy; then 0 per server, plus a reload. | [recipes/wire.md#remote-mcp-server](recipes/wire.md#remote-mcp-server) |
<!-- /gen -->

## Other files

- `self-edit.md`: before any tier 1 or 2 change: loop, guards, recovery.
- `data-paths.md`: server to browser paths, what an extension cannot do.
- `locks.md`: before a tier 2 edit: the structure tests.
- `tools-rpc.md`: every operation, and tools outside the table.
- `maintainer.md`: contracts, tracer bullets, absences, state.
- `egress.md`: the egress router, its grants and services, and the factory's client of it.
- `open-questions.md`: what is unsettled.

## Runtime

- **RT-10** Run one factory process per `SWF_ROOT`: `server/index.ts` calls `startApp`, and the factory opens the SQLite store. `npm run exporter` opens a separate harness with `readOnly: true`. `npm start` runs the server under `scripts/supervise.mjs`, which rebuilds the client before launches in development, skips the rebuild for `.swf-immutable` installs, and relaunches after exit unless stopping.
- **RT-11** Boot order in `openFactory`: model providers resolve, `ConfigStore.start` reads `.swf/settings.json`, then the install callback in `server/app.ts` installs each extension once, the factory extension with its operation rows first, then pi's coding tools, then the other built-ins with theirs, then loads `harness_engineering/`, then `SettingsWatcher.start` configures the root and `harness.resume()` continues an interrupted run.
- **RT-12** `@earendil-works/pi-durable` is pinned at 1.5.0.
- Where state lives: `maintainer.md`.
