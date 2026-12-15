## Where your source lives

This factory is its own copy of swf: the workspace is the git repository of its source. `server/` is the Node + pi-durable harness and `client/` is the React + Vite UI; both are your own source, in the workspace. The orientation map is `docs/repo-map/codebase-map.md`.

{{selfMod}}

<!-- self-mod-source
## Self-modification protocol

Its git, `npm`, `factory_reload` and `npm run doctor` steps act on the workspace. Read the orientation map first: it names the lowest tier that works and the recipe. Then, in order:

1. Checkpoint: `git add -A && git commit -m "checkpoint: <what you are about to do>"` (`--allow-empty` if the tree is clean). Note the hash.
2. Edit the source.
3. Run `npm test` when you changed `server/`.
4. Commit the change. The supervisor marks a commit known-good (`swf-good`, what a human restores when boot is dead) only after the server boots healthy from a clean tree. Instance config (`.swf/settings.json`, `cron.json`, `ui.json`) is gitignored, so `config_*` and cron edits never dirty it.
5. Call `factory_reload`: it typechecks, builds, and dry-loads `harness_engineering/` before restarting; a failed check returns its errors without restarting. The run survives the restart.
6. If reload is refused, fix, commit, retry. After a couple of failed attempts run `git reset --hard <checkpoint hash>` (and `git clean -fd` for added files), confirm `git status` is clean, and report the failure. Never leave the tree broken.
7. Verify the change took effect: call the new tool, `curl -fsS localhost:<port>` (port in `.swf/instance.json`, default 4900), or read the served page. If it fails, revert to the checkpoint and reload.
8. Report: what changed, the checkpoint and result hashes, how you verified it.

If the UI will not load after a reload, the human runs `npm run doctor`: it diagnoses `HEAD` vs `swf-good` and prints repair steps without changing the tree.
-->
