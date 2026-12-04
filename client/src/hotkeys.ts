import type { HotkeyActionId } from "../../shared/ui-ids.ts";
import type { SectionId } from "./uistate.ts";

export type HotkeyAction = { id: HotkeyActionId; label: string; group: "Panels" | "Agent" | "Settings"; combo: string; section?: SectionId };

/** Every rebindable action with its default combo. Overrides live in .swf/ui.json under `hotkeys`. */
export const ACTIONS: HotkeyAction[] = [
  { id: "panel-list", label: "Open or close the list", group: "Panels", combo: "[" },
  { id: "panel-page", label: "Open or close the page", group: "Panels", combo: "\\" },
  { id: "panel-agent", label: "Open or close the agent", group: "Panels", combo: "]" },
  { id: "page-unfocus", label: "Unfocus: close the open page", group: "Panels", combo: "`" },
  { id: "agent-message", label: "Message the agent", group: "Agent", combo: "/" },
  { id: "agent-stop", label: "Stop the agent", group: "Agent", combo: "Cmd+." },
  { id: "agent-queue", label: "When busy: queue or steer", group: "Agent", combo: "b" },
  { id: "agent-new", label: "New session", group: "Agent", combo: "Cmd+Shift+n" },
  { id: "agent-compact", label: "Compact context", group: "Agent", combo: "Cmd+Shift+k" },
  { id: "team-picker", label: "Switch agent", group: "Agent", combo: "~" },
  { id: "settings-open", label: "Settings", group: "Settings", combo: "," },
  { id: "section-agent", label: "Agent", group: "Settings", combo: "s", section: "agent" },
  { id: "section-context", label: "Context", group: "Settings", combo: "c", section: "context" },
  { id: "section-model", label: "Model", group: "Settings", combo: "m", section: "model" },
  { id: "section-prompt", label: "Prompt", group: "Settings", combo: "p", section: "prompt" },
  { id: "section-cron", label: "Cron", group: "Settings", combo: "r", section: "cron" },
  { id: "section-harness", label: "Tools", group: "Settings", combo: "e", section: "harness" },
  { id: "section-team", label: "Members", group: "Settings", combo: "v", section: "team" },
  { id: "section-theme", label: "Theme", group: "Settings", combo: "h", section: "theme" },
  { id: "section-chrome", label: "Interface", group: "Settings", combo: "?", section: "chrome" },
];

/** The combo string of a key event: "Cmd+." (Cmd or Ctrl), "Alt+x", "[", "?". Letters are lower case. */
export function comboOf(event: KeyboardEvent): string {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (["Meta", "Control", "Alt", "Shift"].includes(key)) return "";
  const mods = `${event.metaKey || event.ctrlKey ? "Cmd+" : ""}${event.altKey ? "Alt+" : ""}`;
  const shift = event.shiftKey && (key.length > 1 || /[a-z]/.test(key)) ? "Shift+" : "";
  return `${mods}${shift}${key}`;
}

export function combos(overrides: Partial<Record<string, string>> | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const action of ACTIONS) map.set(overrides?.[action.id] ?? action.combo, action.id);
  return map;
}

export function comboFor(id: string, overrides: Partial<Record<string, string>> | undefined): string {
  return overrides?.[id] ?? ACTIONS.find((action) => action.id === id)?.combo ?? "";
}

/** Display form of a combo: Cmd+. becomes ⌘ . */
export function showCombo(combo: string): string[] {
  return combo.split("+").map((part) => (part === "Cmd" ? "⌘" : part === "Shift" ? "⇧" : part === "Alt" ? "⌥" : part === "Escape" ? "Esc" : part));
}
