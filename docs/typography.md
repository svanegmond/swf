# Client typography

Rules for changing how text looks in `client/src/styles.css` and the components that use it. `AGENTS.md` links here. Read this before you add a class that sets a font size, weight, case, letter spacing or line height.

## Layers

Pick from the highest layer that fits. Never write a number in a component.

1. Ladder. The `:root` block of `client/src/styles.css` holds every size (`--fs-2xs` to `--fs-2xl`, plus `--fs-code`) and every line height (`--lh-tight`, `--lh-body`, `--lh-prose`). A new size goes on the ladder or does not exist.
2. Roles. `.transcript` maps the ladder to what text is for: `--fs-chrome` (speaker line, markers, disclosure heads, chips), `--fs-instrument` (thinking, tool input and output, a compaction summary) and `--fs-turn` (user and assistant prose). Size transcript text by role.
3. Recipes. Shared class groups. The eyebrow recipe (the selector list after the `/* Eyebrow recipe */` comment) makes small uppercase labels. Disclosure chrome (`.disclose-head`, `.disclose-twist`, `.disclose-label`, `.disclose-preview`) is the one collapsible row, rendered by `Disclose` in `client/src/transcript/disclose.tsx`. A transcript marker (`.marker`) is one dim, centred line such as `— new session —`.
4. Components choose a role or a recipe by class name.

## Rules

- No inline `fontSize`, and no `calc()` on an `--fs-*` value.
- Join a recipe instead of copying its properties. An uppercase label belongs in the eyebrow list, not in a new rule with its own `letter-spacing`.
- Apply case, spacing and weight to the label only. A model id, path or name keeps its own case, so do not put an identifier inside an element that uppercases its children.
- An event in the transcript that is not a turn (a reset, a stop, a compaction) is a `.marker` line. Long content behind a marker stays hidden until a click, as `pi.compaction` does in `client/src/transcript/kinds/pi-kinds.tsx`.
- A collapsible row uses `Disclose`. Do not hand-roll a twistie.
- Markdown headings take absolute sizes from `.md h1`–`.md h3`. Inside a small container, scale them down for that container, as `.marker.compaction .md` does.
- Use `--lh-*` for line height. A fixed `px` line height is allowed only when it sets a control's height.
- Do not add a label that restates what the screen already shows. A button that opened a panel does not need a heading that repeats its text, and a card does not need a status chip for the only state it can be in.

## Known gaps

These break the rules today. Do not copy them. Fix one when you touch it.

- `.room-state`, `.decision-label` and `.browse-columns` set their own uppercase and spacing outside the eyebrow recipe.
- `.msg.assistant .md` uses a raw `line-height: 1.65`.
- `.skill-invoked`, `ListsPanel`, `ModelFacts` and `ComposerModelChip` draw their own twisties instead of using `Disclose`.
