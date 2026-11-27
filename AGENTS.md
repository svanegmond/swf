# swf — agent law

Read [VISION.md](VISION.md) for the accepted product direction and in/out tests. It is the single product-alignment document; the instructions below govern implementation, not the limits of what a factory can become.

Orientation map (when present): `docs/repo-orient/`. Generated skill caches under `.git/agents/` are not committed.

<!-- agent: must-know -->
- Before a change to swf itself, read `VISION.md` and `docs/repo-orient/codebase-map.md`; pick the lowest tier that works.
- Run `npm run verify` before calling a change to `server/`, `shared/` or `client/` done.
- Backward compatibility is not a promise: delete the old path in the same change, and keep no shims.
<!-- /agent -->

## Execution discipline

Use the factory's durable conversation and task records for scheduled or long work. Set limits, exercise the changed workflow on the running product, and report diagnostic evidence on failure. Record problems and proposed corrections where later work can inspect them; reporting a correction does not require the reporting job to apply it.

### Compatibility and legacy

Backward compatibility is not a product promise. “Legacy” paths, flags, wire shapes, and shims are technical debt: they duplicate facts, confuse agents, and slow every change. Retire them proactively in the same change that replaces them—delete the old surface, migrate callers, drop dead tests. Do not add compatibility layers for removed upstream (pi-durable) APIs, old UI flows, or deprecated tool names unless a human explicitly asks for a migration window; default is break-and-fix in-repo.

Deprecate without a long tail: no “deprecated but still works forever.” Either the replacement ships and the old path goes away, or the feature stays until cutover is done in one diff. Forks and rescue branches are for humans and incidents, not an excuse to keep two behaviors in main.

## Harness (pi-durable)

The factory is one pi-durable Harness: conversation, tasks, tools, and hooks live in the registry and durable state; swf adds a thin shell (HTTP, WebSocket, UI RPC, metrics, config). Capability grows by **extensions** (`defineExtension` in `server/extensions/` and `harness_engineering/`), not by a second agent runtime or client-only behavior the agent cannot drive.

**Expose durable, don’t shadow it.** When a behavior is already a first-class durable concept (fork, inbox/steer/follow-up, compaction, per-conversation agent, task graph, extension reload, env per cwd, documents, nested tools, etc.), integrate through that path—extension, tool, hook, document, or a watch the client already consumes—rather than reimplementing it in React or ad hoc server state. One operational fact still has one home: one operation, which is the agent's tool and the method a UI control calls when humans need it, wired to the same durable mechanism.

**Upstream is experimental.** `@earendil-works/pi-durable` is not stable 1.0; APIs can change without notice. This is not a goal of “cover every durable API in the product.” On a version bump: read upstream release notes and spec, fix callers, delete dead code. Do not preserve shims for removed upstream features unless swf still needs the *behavior* and durable no longer offers it—in that case, own the behavior in swf explicitly, not as faux parity.

**Adopt new durable features when they earn a surface.** Take something in when (1) a real factory or agent workflow needs it, (2) exposure stays thin (registry install, one extension module, one agent tool, or existing WS/view), (3) the default screen stays calm (off by default, Settings / Harness, or `.swf` config), and (4) non-obvious behavior has a test or drill. Skip feature matrices, settings for every `HarnessOptions` knob, or reimplementing generation, compaction, or the task scheduler in swf.

“Expose durable” is a default integration stance, not a mandate to surface every knob.

## Implementation constraints

- Use one factory process per `SWF_ROOT`, and use the durable conversation graph for children, fork, and rewind.
- Render working material through pages and registered Focus views. Keep the composer for submissions and the transcript for turns and tools; neither substitutes for a working interface.
- Keep the default screen calm. Reveal optional controls through configuration or use.
- Define behavior in shared schemas and registration tables rather than per-feature lists. Controls and tools act on the same underlying records.
- Keep host authentication and service credentials out of project tool shells. File checks do not sandbox an unrestricted shell.
- Register agent tools and human-facing configuration through durable extensions.
- Keep browser requests and updates on the shared RPC and WebSocket connection. Use thin HTTP for health, metrics, and extension routes rather than a new API per feature.
- Tests do not assert on source text (reading a file and regex-matching it): enforce structure with types and build boundaries (`tsconfig` `rootDir`/`references`, exhaustive `Record<Union, …>`, a narrowed function signature), or test behavior at an interface.

## Hygiene rules

The hygiene standards (`design-hygiene`, `code-hygiene`, `test-hygiene`) apply in this repository; the rules here outrank them.

- Design authorities: the implementation constraints above, [the locks](docs/repo-orient/locks.md) for enforced structure, [the recipes](docs/repo-orient/recipes/) for how each kind of thing is added, and [VISION.md](VISION.md) for what belongs.
- Code: client type sizes come from the `--fs-*` ladder in `client/src/styles.css`; no inline `fontSize`, and no `calc()` offsets on an `--fs-*` value. Before changing how client text looks, read [the typography reference](docs/typography.md).
- Exclusions: `test/operation-surface.test.ts` (LK-17) and its whole-object snapshots `test/snapshots/surface.json` and `test/snapshots/calls.json` are kept as the agent-facing API contract; review the diff when updating with `-u`.

## Repository orientation

When researching, refactoring, or tracing code in this repository, read the orientation below before searching the tree. If that directory is missing, or its checks fail, run the repo-orient skill. The orientation is a cache of claims checked against the source. When it disagrees with the source, the source wins. When refreshing it, follow [the orientation conventions](docs/repo-orient/conventions.md).

The orientation is kept at `docs/repo-orient/` in this working tree. It is the map at the commit named in that directory's `state.json`.
