# Self-edit loop, guards, recovery

For tier 1 and 2 changes (`codebase-map.md`). In a mount, the build, git, `swf-good` and doctor below act on the install, not the workspace.

## Loop
1. Checkpoint: `git add -A && git commit --allow-empty -m "checkpoint: …"`. Note the hash.
2. Read the recipe and `locks.md`, then edit.
3. `npm test`. For tier 2, `npm run verify`: typecheck, build, tests, then `test/boot-check.ts`, the only step that boots this tree before a restart.
4. Commit everything, pages and `.swf/` included, so the tree is clean.
5. Call `factory_reload`.
6. Refused: fix, commit, call again. Still refused after two tries: `git reset --hard <checkpoint>`, `git clean -fd`, report.
7. Verify. "Reloaded" means the server restarted and every module loaded. In development, no supervisor build-error log was recorded. An immutable install ignores stale build-error logs. Check `git rev-parse swf-good` equals `HEAD`, then run the recipe's live step. A client change shows after the human refreshes the tab.

## Guards
- **SE-1** In development, `factory_reload` runs `npm run typecheck`, then `npm run build` into a scratch directory in `CODE_ROOT`. An immutable install skips both source checks. Both modes dry-load workspace `harness_engineering/`. A failed check returns "Reload refused." with the command and output tail, writes no sentinel, does not restart, and keeps the edits.
- **SE-2** On a passed gate `factory_reload` writes a requested sentinel at `.swf/reload.json` and schedules the process to exit 0 after a 1.5 s grace period. The development supervisor builds before launch; an immutable install starts the shipped client directly. After loading harness modules, boot marks a requested sentinel done, recording any load errors. The durable agent call is rerun; a matching task id and a done or rolled-back sentinel yields the restart result without running the gate again.
- **SE-3** The gate runs no tests and no `test/boot-check.ts`. Typecheck covers `.ts` only, so `.mjs` modules are never typechecked. Last, it dry-loads the workspace's `harness_engineering/` with the boot loader (`server/harness-check.ts`) and the running factory's built-in operation names and built-in extensions with their tool names, and refuses on a load error, such as `.mjs` syntax or a reused extension or tool name.
- **SE-4** No check runs after edits on its own. The run-end typecheck-build hook was deleted in a14ad3d.
- **SE-5** In development, the supervisor builds the client into `client/dist.tmp` and swaps it in on success. On failure it keeps the old build and writes `.swf/build-error.log`. An immutable install skips the build and starts its shipped `client/dist` directly. Both modes start `node server/index.ts`, which strips types and checks none.
- **SE-6** `swf-good` moves to `HEAD` only when `/api/health` answers within 20 s, the server is still up, a WebSocket smoke check passes (`hello`, then a `factory_status` call answers ok), `.git` exists and `git status --porcelain` is empty. Otherwise the supervisor logs a line and the tag stays.
- **SE-7** Unless stopping, the supervisor relaunches the server after it exits. After three consecutive exits within 10 s each it waits up to 30 s between tries, logs a hint to run doctor, retries a bounded number of times, and exits non-zero when exhausted. It does not reset or check out git or run doctor itself (SE-15); it can move `swf-good` after a healthy boot (SE-6).
- **SE-17** The UI's restart button calls `factory_reload` without an agent task. A gate refusal throws "Reload refused." and requests no restart or new sentinel. A pass writes a requested sentinel with task id 0, schedules exit, and returns `{ restarting: true }` before exit; the browser call has no durable result to replay.
- **SE-8** The rerun agent call answers an error naming `.swf/build-error.log` when a development supervisor build failed, an error listing modules that did not load, or "Reloaded". An immutable install ignores stale build-error logs because no source build ran. A successful development supervisor build removes a stale log. A completed durable result never changes on later replays.

## Failures nothing catches
- **SE-9** A server that typechecks but throws at boot loops under the supervisor; the run cannot resume, and only a human recovers it with `npm run doctor` (SE-15).
- A broken tool or client still passes the health check and the smoke call, so `swf-good` moves to that commit (swf-1zc.5).
- An uncommitted or untracked file keeps `swf-good` from moving, and only the supervisor's log says so. Doctor then restores an older commit (swf-1zc.6).
- **SE-10** The base prompt comes from the install per mode: a mount is told its source is in `CODE_ROOT`, that `read` may reach it while `write`/`edit` do not, and that platform edits change every mount; a mint, that the source is its own. The git self-modification protocol lives in `mint.md`'s `self-mod-source` block and is injected via `{{selfMod}}` for mint and mount when the install is editable; an immutable install (`.swf-immutable` in `CODE_ROOT`) omits it for both. `SYSTEM_PROMPT.md` holds only the workspace's additions.
- A module that loads and fails later. Without the supervisor (`npm run serve`), `factory_reload` stops the factory and nothing restarts it.

## Boot-critical files
- **SE-11** Everything `server/index.ts` imports: `server/` and the `shared/` files it uses. A throw inside `startApp` stops boot.
- **SE-12** An unreadable or schema-invalid `.swf/settings.json` stops boot when `EffectiveSettings` reads it through `ConfigStore.settings()`. Edit it with `config_set`, which validates the document; a value that passes document validation can still fail when applied.
- **SE-13** No enabled provider at all: no reachable router, no `SWF_INFERENCE_API_KEY`, and no stored Codex or Anthropic login (`requireConfiguredProviders` throws). A configured router that is unreachable at boot is logged and skipped; one that refuses `SWF_EGRESS_KEY` throws.
- `package.json` dependencies, `scripts/supervise.mjs`, and a module whose default export never resolves.
- Not boot-critical: a module that throws (skipped), `client/` (the old build stays), a bad config edit while running (the last good one stays).

## Needs no reload
- **SE-14** Pages, surface documents, the four config domains (by `config_set` or file edit), extension switches, `SYSTEM_PROMPT.md`, snippets and `.swf/prompts/` overrides (read on each request), pinned skills (`pinnedSkills`), and module settings read inside `run` or `execute`.
- Needs a reload: `server/`, `shared/`, `client/` (plus a tab refresh), `harness_engineering/`, remote MCP rows. A new environment variable needs the human to restart the supervisor.

## Recovery when boot is dead
- **SE-15** The human runs `npm run doctor`. If the tree is dirty or `HEAD` is not `swf-good`, it commits everything, untracked files included, to a `rescue/<time>` branch. Then `git reset --hard swf-good`, `npm install`, a client build, and it records the rollback in `.swf/reload.json`. With no `swf-good` tag, doctor refuses.
- Every tracked file returns to `swf-good`, pages, `.swf/*.json`, the prompt and modules included, when the workspace is the checkout. Later work survives only on the rescue branch. SQLite is untouched, so the interrupted run resumes on the restored code.
- **SE-16** Doctor keeps a pending sentinel (same task id) and adds `rolledBack`, so a resumed `factory_reload` answers an error naming the swf-good commit and rescue branch, without rerunning the gate or restarting. Only with no pending sentinel does doctor write task 0, and then the resumed call runs the gate and restarts once more. Check `git branch --list 'rescue/*'` first.
