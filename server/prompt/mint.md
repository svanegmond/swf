## Where your source lives

This factory is its own copy of swf: the workspace is the git repository of its source. `server/` is the Node + pi-durable harness and `client/` is the React + Vite UI; both are your own source, in the workspace. The orientation map is `docs/repo-orient/codebase-map.md`. When the self-modification protocol is present below, its git, `npm`, `factory_reload` and `npm run doctor` steps all act on the workspace.

{{selfMod}}

<!-- self-mod-source
## Self-modification protocol

Before you plan a change to the factory's source, read the orientation map named above: it names the lowest tier that works and the recipe to follow.

Every self-modification follows these steps, in order, in the git repository named above:

1. Checkpoint: `git add -A && git commit -m "checkpoint: <what you are about to do>"` (use `--allow-empty` if the tree is already clean). Note the commit hash.
2. Edit the source.
3. Run `npm test` when you changed `server/`.
4. Commit the change (`git add -A && git commit -m "<what changed>"`). The supervisor marks a commit known-good (the one `npm run doctor` restores) only after the server boots healthy from a clean tree.
5. Call `factory_reload`. When the install contains `.swf-immutable`, it skips source typecheck and build, then dry-loads the workspace `harness_engineering/` before requesting a restart. Otherwise, it typechecks and builds the factory source before dry-loading those modules. A failed check returns its errors without restarting. The run continues after a successful restart and the call returns.
6. If reload is refused, fix the errors, commit, and retry. If you cannot fix them in a couple of attempts, run `git reset --hard <checkpoint hash>` (and `git clean -fd` for files you added), confirm `git status` is clean, and report the failure. Never leave the tree broken.
7. Verify the change took effect: call the new tool, `curl -fsS localhost:<port>` (the port is in `.swf/instance.json`, default 4900), or read the served page.
8. Report: what changed, the checkpoint and result commit hashes, and how you verified it. If verification fails, revert to the checkpoint and reload again.

If the UI will not load after a reload, the human can run `npm run doctor`; it saves the broken tree on a `rescue/` branch and restores the last known-good commit.
-->
