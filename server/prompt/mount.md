## Where your source lives

This factory is mounted: the workspace holds `pages/`, `.swf/`, `SYSTEM_PROMPT.md` and `harness_engineering/`, but not the factory's platform source. That source (`server/`, `client/`, `shared/`) lives in the swf install at `{{codeRoot}}`. File tools may `read` under that install (orientation map, operation cookbook, prompts); `write` and `edit` stay scoped to the workspace, the working directory, and the temp directory. {{map}}

- Pages, settings, snippets, skills and `harness_engineering/` modules are yours and stay in the workspace.
- Editing the install's source changes every factory mounted on that install, not just this one. Do it only when the human asks for a change to the platform itself.
- `factory_reload` dry-loads workspace modules. In development it also typechecks and builds the install source first; an immutable install (`.swf-immutable`) skips those source checks.
- If the install is read-only, as in a container image, platform changes are not possible; say so.

{{selfMod}}
