import { DOMAIN_FILES } from "../../../shared/domains.ts";
import type { SectionId } from "../uistate.ts";

/** Who a Settings change reaches. Each rail group is one scope, marked by a colour stripe. */
type Scope = "agent" | "team" | "factory" | "interface";

type SectionItem = {
  id: SectionId;
  label: string;
  icon: string;
  /** The page foot: only a file the cards do not show and a reader would not guess; the default `settings.json` and `ui.json` need none. */
  foot?: string;
};

type SectionGroup = { scope: Scope; label: string; items: SectionItem[] };

/** The Settings rail. Every SectionId appears exactly once. */
export const SECTION_GROUPS: SectionGroup[] = [
  {
    scope: "agent",
    label: "Agent",
    items: [
      { id: "agent", label: "Identity", icon: "agent" },
      { id: "prompt", label: "Prompt", icon: "prompt", foot: "Each layer is saved in .swf/ or the file its card names." },
      { id: "context", label: "Context", icon: "context" },
    ],
  },
  {
    scope: "team",
    label: "Team",
    items: [
      { id: "team", label: "Members", icon: "agent" },
      { id: "model", label: "Model", icon: "model" },
    ],
  },
  {
    scope: "factory",
    label: "Factory",
    items: [
      { id: "harness", label: "Tools & extensions", icon: "harness" },
      { id: "skills", label: "Skills & snippets", icon: "prompt", foot: "Each snippet's text is saved in its own file." },
      { id: "cron", label: "Cron", icon: "cron", foot: `Jobs are saved in ${DOMAIN_FILES.cron}.` },
      { id: "behaviour", label: "Run behaviour", icon: "refresh" },
      { id: "safety", label: "Safety limits", icon: "warn" },
      { id: "deploy", label: "Deploy", icon: "branch" },
      { id: "all", label: "All keys", icon: "harness" },
    ],
  },
  {
    scope: "interface",
    label: "Interface",
    items: [
      { id: "theme", label: "Appearance", icon: "theme" },
      { id: "chrome", label: "Layout", icon: "theme" },
      { id: "keys", label: "Keys", icon: "keys" },
    ],
  },
];

export function sectionGroupOf(id: SectionId): SectionGroup {
  const group = SECTION_GROUPS.find((entry) => entry.items.some((item) => item.id === id));
  if (!group) throw new Error(`settings section ${id} has no rail group`);
  return group;
}

export function sectionItem(id: SectionId): SectionItem {
  return sectionGroupOf(id).items.find((item) => item.id === id)!;
}
