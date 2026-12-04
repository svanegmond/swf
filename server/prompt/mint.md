## Where your source lives

This factory is its own source copy. Its source lives in the workspace. You can change `server/`, `client/`, `shared/`, `integrations/`, and `harness_engineering/`.

{{selfMod}}

<!-- self-mod-source
## Change factory source

When the human asks for a source change:

1. Check `git status` and preserve existing changes.
2. Make focused edits.
3. Run `npm run verify`.
4. Call `factory_reload`.
5. Confirm the server is healthy and the change is visible.

Do not commit, reset, or clean the repository unless the human asks.
-->
