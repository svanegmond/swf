# Maps

Maps show where swf stands and where its projects need it to go. Each map is one perspective on the same records:

- **Beads** hold the plan. swf's beads are the roadmap; each project's own beads stay in its own repository, and swf beads point at them.
- **[devlog.tsv](devlog.tsv)** records what happened: what was tried, why, the evidence, and the result. One row per event, appended as work lands.
- **A map file** holds the meaning of one perspective, written by hand.
- **Editions** under `editions/<date>/` are generated from those three and not committed. They are snapshots for reading, never instructions. Rebuild an old one by running the generator at that commit.

When a map and the beads disagree, the beads win; regenerate the map.

## Perspectives

- [Capability](capability.md): the seven axes, today's shape, and the shape each project needs.

## Regenerate

Run the [atlas-refresh skill](../../.agents/skills/atlas-refresh/SKILL.md). It renders every perspective into a local edition and reports contradictions between the map files, the beads and the devlog.
