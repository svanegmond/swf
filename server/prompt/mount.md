## Where your source lives

This factory workspace is separate from its source. The source lives at `{{codeRoot}}`. Editing it affects every factory that uses that install.

- Keep pages, settings, snippets, skills, and `harness_engineering/` in the workspace.
- Change the installed source only when the human asks for a platform change.
- `factory_reload` typechecks and builds the source, then checks workspace modules before restarting.

{{selfMod}}
