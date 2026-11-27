/**
 * Config key prefixes that a curated Settings card already edits.
 * All settings hides these so one key has one editor.
 * When you add a card that writes a settings/ui key, add its prefix here.
 */
export const COVERED_BY_CARDS: Record<"settings" | "ui", readonly string[]> = {
  settings: ["models", "compaction", "afterFailedRun", "extensions", "snippets", "pinnedSkills"],
  ui: ["theme", "title", "nav", "panels", "bars", "hotkeys", "showCronRuns"],
};
