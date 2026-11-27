# Operation cookbook (executable)

This directory is the **executable cookbook** for swf operations. Each JSON file holds a few useful calls that `test/operation-fixtures.test.ts` runs against the real operation table with `fauxApp`, so copied examples fail in CI when behavior drifts.

The operation row and `test/snapshots/surface.json` still define the full schema. Focused tests (for example `test/models-catalog.test.ts`) own edge cases. `docs/repo-orient/` only tells you where those pieces live.

- Open the file named after the operation (`models_catalog.json`, `surface_push.json`, …).
- Optional top-level `bootstrap.files` seeds workspace files before each case in that JSON file (see `pages_list.json`).
- Read each case's `note` before copying a request, especially when `callers` excludes `agent`.
- When you intentionally change response shape, update the fixture and any focused behavior test together.