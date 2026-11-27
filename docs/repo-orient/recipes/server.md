# Recipes: operations, settings, switches, cron

"Reload" means the loop in `self-edit.md`. Locks are in `locks.md`.

- **RS-1** `fauxApp(settings, { harnessFiles })` in `test/support/faux.ts` boots the whole app on a free port, with a scripted faux model and in-memory storage. `harnessFiles` drops modules into its `harness_engineering/`.
- **RS-2** Every repository path and code name in backticks in this file exists in the tree.
- **RS-3** A settings write through `config_set` or `config_delete` is applied to the root agent before the call returns. If the watcher rejects it, the file rolls back to the prior text and the call fails with `rejected: …`.

## Agent tool or browser method
- Want: a tool the agent calls and the browser calls by the same name.
- Read first: `tools-rpc.md` and the existing rows' descriptions; `server/operations.ts`; `integrations/audit.mjs` (module shape) or a `harnessFiles` fixture in `test/harness-engineering.test.ts`.
- Edit: Module: in `harness_engineering/<name>.ts`, `sdk.host.operation({ name: "<noun>_<verb>", description, args: { field: sdk.schema.str({ description }) }, run: (args, task) => result })`, with `args` a plain map, not `sdk.schema.obj`. Built-in: an `operation({ … })` row in the `*Operations` function that owns its area (such as `factoryControlOperations` or `cronOperations`), or in an extension's own `operations.add`; `agentTask(task, name)` when it needs the agent's run; the client call; `npx vitest --run -u test/operation-surface.test.ts` and review the diff of `test/snapshots/surface.json`; a test on `fauxApp`.
- Prove: `npm test`, including `test/parity.test.ts`; `npm run typecheck` for typed client calls; reload; call the tool, and `TestClient.rpc` the same name. If it is missing, the module did not load: see `harness_list` and server stdout.
- Do not: write a tool and a browser method separately (`server/prompt/base.md`, Operations); use a name that is not `noun_verb` or is taken (`Operations.add` throws, and a module then fails to load); reuse a built-in name in a module (the reload check refuses it); define a row in `server/app.ts`; call a client `rpc()` with a name outside `OperationName` (`client/src/store.ts`, `shared/operation-names.ts`); assume the type check covers calls in scripts; duplicate a tier 0 capability.
- **RS-4** `pages_update` already replaces page content or appends with `append: true`.
- **RS-5** The router's upstreams are rows in `egress/upstreams.mjs`, and the factory mounts as models only those with a `ROUTE_TOKENS` entry in `server/models.ts`.
- Tier: 1 module; 2 built-in.
- For: mint, mount, downstream (module); mint, maintainer (built-in).
- Exemplar: `integrations/audit.mjs`; harness fixtures in `test/harness-engineering.test.ts`; built-in rows, commit db609cd.

## Settings field
- Want: a new key in `.swf/settings.json` or `.swf/ui.json`.
- Read first: `SettingsSchema` and `UiSchema` in `server/config.ts`; commit c95c786.
- Edit: the field with a `description` in `SettingsSchema` or `UiSchema`; a default in `DEFAULT_SETTINGS` unless it is `opt(...)`; the reader, `store.current` at each use, or `server/settings-watcher.ts` when it shapes the root agent; optionally a card in `client/src/settings/sections.tsx` and its prefix in `COVERED_BY_CARDS` (`client/src/settings/covered-keys.ts`); a test.
- Prove: `npm test`, where `test/config-describe.test.ts` walks every property; reload; `config_describe` with the key; `config_set` it and see the effect.
- Do not: leave a property without a description; hand-list All settings rows; call `configure(` for Lead or a roster member outside `server/settings-watcher.ts` (`test/config-authority.test.ts`); a child goes through `EffectiveSettings.configureChild`; keep the old key beside the new one (`AGENTS.md` Compatibility and legacy).
- Tier: 2.
- For: mint, maintainer.
- Exemplar: commit c95c786 (`cwd`).

## Extension switch and module settings
- Want: switch an extension off and on, or give a module its own settings.
- Read first: `server/settings-watcher.ts`; `integrations/audit.mjs`; commit 350db45.
- Edit: Switch: no edit. Every installed extension except `factory` obeys `settings.extensions.<name>`; absent means on. Module settings: return `settings: sdk.schema.obj({…})` with a `description` on every property, and read `sdk.host.store.settings().extensionSettings?.<name>` inside `run` or `execute`. Built-in in the tool presets: `TOGGLEABLE_EXTENSIONS` and `PRESET_EXTENSIONS` in `shared/tool-presets.ts`, `EXTENSION_INFO` in `server/extensions/info.ts`, `test/tool-presets.test.ts`. Off by default: `DEFAULT_EXTENSIONS` in `server/config.ts`.
- Prove: `test/harness-engineering.test.ts`, `test/config-plugin-settings.test.ts`; live, `config_set` settings `extensions.<name>` to false and the tools are gone, with no reload.
- Do not: leave a settings property undescribed (the module fails to load); read settings at load time (a change then needs a reload).
- Tier: 0 switch; 1 module settings; 2 built-in.
- For: mint, mount, downstream.
- Exemplar: commit 350db45; `integrations/audit.mjs`.

## Cron job shape
- Want: a scheduled prompt, or a new field on cron jobs.
- Read first: `CronJobSchema` and `cronProblem` in `server/config.ts`; `server/extensions/cron.ts`.
- Edit: Job: `config_set` domain cron, key `<job>`, value `{ prompt, every | at | cron, enabled?, precondition?, vars?, runAs? }`. Field: `CronJobSchema` with a description; `cronProblem` for cross-field rules; behavior in `runPrecondition` or `renderJobPrompt` (`server/extensions/cron.ts`); the editor's `JobDraft` in `client/src/settings/sections.tsx` and the list in `client/src/cron/CronJobsPanel.tsx`; `test/cron-precondition.test.ts`.
- Prove: `npm test`; reload; `config_describe` domain cron; `cron_run` fires the job now and skips its precondition.
- Do not: set two schedule fields (`cronProblem` rejects it); build a second scheduler or a loop that re-prompts (`VISION.md` Boundaries; `AGENTS.md` Execution discipline).
- Tier: 0 job; 2 field.
- For: mint, mount, downstream (job); mint, maintainer (field).
- Exemplar: the `precondition` field across `CronJobSchema`, `runPrecondition` and `JobDraft`.

## Egress service
- Want: a new upstream service the router reaches for an egressor, and, when it serves models, a provider the factory offers.
- Read first: `egress/AGENTS.md`; `egress.md`; `egress/upstreams.mjs`, `egress/state.mjs` and `server/opencode-go.ts`, the exemplar.
- Edit: in `egress/upstreams.mjs`, one `upstream(id, …)` row (`issuer`, `origin`, `base`, `headers` unless bearer, and its named `permissions` with `rule(...)`); adding the upstream is the only code; the credential it uses and the grants for each egressor that may use it are data, added to `state.json` on the host with the router stopped (`credentials.<name>` with `kind`, `issuer` and the value; `grants.<egressor>.<upstream>` with `permissions` and `credential`), and `validate` in `egress/state.mjs` checks both and the duplicate-key rule needs no new line; an OAuth issuer new to the router also needs its refresh entry in `OAUTH_ISSUERS` in `egress/oauth.mjs`; for a model provider, an upstream id equal to the pi provider id, a `ROUTE_TOKENS` entry and a registration in `createFactoryModels` in `server/models.ts`, with its provider builder beside it; the file name in the root `Dockerfile` if the factory image needs a new router file; tests in `egress/egress.upstreams.test.mjs`, `egress/egress.test.mjs`, `test/egress-routes.test.ts` (the `expectTypeOf` union and the accepted-ids list) and `test/provider-sources.test.ts`, plus the new credential and grant in the fixture state `test/support/egress-state.mjs` builds; the setup notes in `deploy/README.md` and any rule in `egress/AGENTS.md`.
- Prove: `npm run test:egress`; `npm test`; `npm run typecheck`, where `test/egress-routes.test.ts` fails if a `ROUTE_TOKENS` key is not an upstream id; then, with a router started on a `state.json` that holds the new credential and grant, `GET /routes` lists the upstream for the granted egressor and not for another.
- Do not: give a model upstream an id other than its pi provider id, or expect a missing `ROUTE_TOKENS` entry to fail anything: it only leaves the upstream unmounted (LK-22 pins the ids that exist); let an egressor choose the upstream or send its own credential; put a key in a project shell, a workspace file or a log; add an egressor key or key to `state.json` that equals another's (the router refuses to start); widen an allowlist past the paths the factory calls; reach a live provider from the test suite.
- Tier: 2.
- For: maintainer.
- Exemplar: commit 19bc892 (OpenCode Go).
