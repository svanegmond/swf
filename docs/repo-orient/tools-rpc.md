# Agent tools and browser methods

[VISION.md](../../VISION.md) calls for people and the agent to read the same records and use equivalent operations, subject to permissions. In this tree that is one table: an operation row in `server/operations.ts` is one agent tool and one browser method under one `noun_verb` name.

## Operations

- **TI-1** Every built-in operation row, as the registry lists it when an app boots with no modules. The file after each name is a static hint, not evidence that the row exists. `(agent only)` marks a row that refuses a browser call. Recognized rows from `harness_engineering/` modules and `integrations/` templates are listed apart by a best-effort static search for literal `operation({ name: "..." })` calls. Calls with reordered properties or computed names may be absent. A module adds rows with `sdk.host.operation` at boot, and a template adds rows only once copied in; neither list is runtime evidence.

<!-- gen: operations cmd: python3 docs/repo-orient/proof/lists.py operations -->
- `conversation_archive` server/conversation-nav-rpc.ts
- `conversation_branch` server/conversation-nav-rpc.ts
- `conversation_branches` server/conversation-nav-rpc.ts
- `conversation_send` server/conversation-nav-rpc.ts
- `surface_push` server/extensions/agent-surface.ts
- `background_send` server/extensions/background.ts (agent only)
- `background_spawn` server/extensions/background.ts (agent only)
- `background_status` server/extensions/background.ts (agent only)
- `background_stop` server/extensions/background.ts (agent only)
- `cron_history` server/extensions/cron.ts
- `cron_run` server/extensions/cron.ts
- `cron_status` server/extensions/cron.ts
- `config_delete` server/extensions/factory-control.ts
- `config_describe` server/extensions/factory-control.ts
- `config_get` server/extensions/factory-control.ts
- `config_set` server/extensions/factory-control.ts
- `context_compact` server/extensions/factory-control.ts
- `context_info` server/extensions/factory-control.ts
- `inbox_list` server/extensions/factory-control.ts
- `inbox_withdraw` server/extensions/factory-control.ts
- `session_new` server/extensions/factory-control.ts
- `skills_list` server/extensions/factory-control.ts
- `skills_read` server/extensions/factory-control.ts
- `snippets_delete` server/extensions/factory-control.ts
- `snippets_get` server/extensions/factory-control.ts
- `snippets_list` server/extensions/factory-control.ts
- `snippets_set` server/extensions/factory-control.ts
- `tasks_list` server/extensions/factory-control.ts
- `traces_report` server/extensions/factory-control.ts
- `pages_create` server/extensions/pages.ts
- `pages_delete` server/extensions/pages.ts
- `pages_list` server/extensions/pages.ts
- `pages_mkdir` server/extensions/pages.ts
- `pages_read` server/extensions/pages.ts
- `pages_update` server/extensions/pages.ts
- `factory_reload` server/extensions/reload.ts
- `subagent_run` server/extensions/subagent.ts (agent only)
- `harness_list` server/rpc-config.ts
- `models_catalog` server/rpc-config.ts
- `prompt_read` server/rpc-config.ts
- `prompt_write` server/rpc-config.ts
- `prompts_list` server/rpc-prompts.ts
- `prompts_reset` server/rpc-prompts.ts
- `prompts_set` server/rpc-prompts.ts
- `room_close` server/rpc-team.ts
- `room_list` server/rpc-team.ts
- `room_read` server/rpc-team.ts
- `room_rename` server/rpc-team.ts
- `team_agents` server/rpc-team.ts
- `team_answer` server/rpc-team.ts
- `team_ask` server/rpc-team.ts
- `team_members` server/rpc-team.ts
- `team_send` server/rpc-team.ts
- `team_state` server/rpc-team.ts
- `team_status` server/rpc-team.ts
- `workspace_delete` server/rpc-workspace.ts
- `workspace_git_diff` server/rpc-workspace.ts
- `workspace_git_status` server/rpc-workspace.ts
- `workspace_list` server/rpc-workspace.ts
- `workspace_read` server/rpc-workspace.ts
- `workspace_upload` server/rpc-workspace.ts
- `workspace_write` server/rpc-workspace.ts
- `agent_get` server/rpc.ts
- `entries_list` server/rpc.ts
- `entries_summary` server/rpc.ts
- `factory_status` server/rpc.ts
<!-- /gen -->

Module and template rows, by static text search (not runtime evidence):

<!-- gen: module-operations cmd: python3 docs/repo-orient/proof/lists.py module-operations -->
- `browser_open` integrations/browser-use.mjs
- `drive_mkdir` integrations/drive.mjs
- `drive_move` integrations/drive.mjs
- `drive_save` integrations/drive.mjs
- `drive_search` integrations/drive.mjs
- `drive_share` integrations/drive.mjs
- `drive_trash` integrations/drive.mjs
- `drive_unshare` integrations/drive.mjs
- `drive_upload` integrations/drive.mjs
- `fleet_call` integrations/fleet.mjs
- `fleet_list` integrations/fleet.mjs
- `gmail_add_labels` integrations/gmail.mjs
- `gmail_create_label` integrations/gmail.mjs
- `gmail_draft` integrations/gmail.mjs
- `gmail_drafts` integrations/gmail.mjs
- `gmail_labels` integrations/gmail.mjs
- `gmail_read` integrations/gmail.mjs
- `gmail_remove_labels` integrations/gmail.mjs
- `gmail_save_attachment` integrations/gmail.mjs
- `gmail_search` integrations/gmail.mjs
- `gmail_send` integrations/gmail.mjs
- `mcp_connect` integrations/mcp.mjs
- `prom_alerts` integrations/prometheus.mjs
- `prom_query` integrations/prometheus.mjs
<!-- /gen -->

`conversation_branch` starts an edit or aside branch and returns `{ conv }`. The source keeps running. For an edit, `prompt` is the id of a user prompt in the source conversation; entry ids are global across the factory, and `entries_list` lists newest first unless its query says `order: "ascending"`. An id outside the source's history is refused as `entry N is not in conversation C`. An aside's prompt says the source is still handling the last request, so the aside answers only its side question.

`conversation_branches` takes optional `showArchived` and returns `{ roots, hasArchived? }`, with Lead first, then roster member roots, then helper roots. The `branches` topic pushes the default unarchived tree. The client derives chip placements from it.

`conversation_archive` archives or unarchives (`archived: false`) a branch or helper root conversation.

`conversation_send` takes a nonblank `answer` and an optional `note`. It sends one input to the immediate source of a branch. Browser calls supply `conv` and `nonce`. The tool defaults them to its calling conversation and invocation. Reuse a nonce on the same branch to read the same submission's current `{ source, submission, state }` receipt without sending again.

- **TI-5** Every browser method is an agent tool and every swf tool is a row, so no browser method lacks a tool and there is nothing to mark for that convention. `test/parity.test.ts` holds both directions; `test/snapshots/surface.json` pins the built-in names, each with its extension.
- **TI-4** The `(agent only)` rows act on the calling conversation through its durable task. `agentTask` refuses a browser call with "<name> runs only as an agent's tool call".
- **TI-6** Two rows answer by caller. `factory_reload` from the agent is rerun after the restart and returns what it came to; from the browser it returns `{ restarting: true }` once the restart is requested. `session_new` from the agent continues its run in a fresh context through the handoff control and requires `handoff`; from the browser it resets the target conversation (`conv`, defaulting to root).
- **TI-7** `Operations.callFromBrowser` refuses rows whose extension is off under `EffectiveSettings`. Extension switches are shared across the factory. A refused call carries code `extension-off`.
- **TI-8** Operation cookbook. Worked calls live in `test/fixtures/operations/<name>.json`; `test/operation-fixtures.test.ts` runs them through `fauxApp`. Read `test/fixtures/operations/README.md` before copying requests.
- **TI-9** `models_catalog` routing: row in `server/rpc-config.ts` → `shared/catalog-query.ts`, catalog types/filter, `server/openrouter-capability.ts` (`catalogRows`); callers `client/src/model/catalog.ts`, `test/evals/runner.ts`; examples `test/fixtures/operations/models_catalog.json`; behavior edges `test/models-catalog.test.ts`, `test/catalog-query.test.ts`.
- **TI-10** `surface_push` routing: row in `server/extensions/agent-surface.ts` (`surfaceOperation`); push/focus wiring in `server/app.ts`; examples `test/fixtures/operations/surface_push.json`; behavior edges `test/agent-surface.test.ts`, `test/surface-files.test.ts`.
- **TI-11** `config_get` / `config_set` routing: rows in `server/extensions/factory-control.ts`, `server/config-ops.ts` and `server/config.ts`; examples `test/fixtures/operations/config_get.json` and `config_set.json`; behavior edges `test/config-authority.test.ts`, `test/config-plugin-settings.test.ts`.
- **TI-12** `config_describe` routing: `server/config-describe.ts` via `config-ops.ts`; example `test/fixtures/operations/config_describe.json`; behavior edges `test/config-ops.test.ts`, `test/config-describe.test.ts`.
- **TI-13** Pages operations routing: `server/extensions/pages.ts` and `server/pages.ts`; cookbook `test/fixtures/operations/pages_{list,read,create,update,mkdir,delete}.json`; behavior edges `test/pages-list.test.ts`, `test/pages-subagent.test.ts`.
- **TI-14** `conversation_branches` routing: `server/conversation-nav-rpc.ts` and `server/branches.ts`; example `test/fixtures/operations/conversation_branches.json`; behavior edges `test/branches.test.ts`, `test/factory-tools.test.ts`.
- **TI-15** `entries_summary` routing: row in `server/rpc.ts` → `server/entries-summary.ts`; cookbook `test/fixtures/operations/entries_summary.json`; behavior edges `test/entries-summary.test.ts`; agent eval `test/evals/tasks/entries-summary-diagnose.ts`. Compact timeline rows replace ad hoc Python/Node/sqlite wrangling of `.swf/factory.sqlite`. Full entry detail stays on `entries_list` with `minEntryId`/`maxEntryId`.
- **TI-16** Running revision and recent harness faults: `server/revision.ts` (`REVISION` file, else `git rev-parse HEAD`) and `server/recent-reports.ts` (bounded `onReport` ring) attach to `/api/health` and `factory_status` via `server/app.ts` / `server/factory.ts` / `server/rpc.ts`; tests `test/revision.test.ts`, `test/recent-reports.test.ts`.
- **TI-17** Fleet dial-in: `integrations/fleet.mjs` registers `fleet_list` and `fleet_call`. Targets come from `extensionSettings.fleet.targets`; the bearer is a named credential via `sdk.host.credentials`, never a settings value. `fleet_call` coerces stringified `params` to an object. Behavior edges `test/fleet-integration.test.ts`.

## Tools outside the table

- **TI-2** The `coding-tools` extension from pi-durable adds `read`, `write`, `edit` and `bash`.
- **TI-3** `integrations/mcp.mjs` builds its tools with `sdk.defineTool`, because an MCP result can carry images and an operation result is one text block. Such a tool has no browser method. These tools remain outside the operation table:

<!-- gen: tools cmd: python3 docs/repo-orient/proof/lists.py tools -->
- `<name>-<tool>` integrations/mcp.mjs
- `<name>-tools_call` integrations/mcp.mjs
- `<name>-tools_describe` integrations/mcp.mjs
- `<name>-tools_search` integrations/mcp.mjs
<!-- /gen -->
