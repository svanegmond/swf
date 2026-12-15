import type { HotkeyActionId } from "../../shared/ui-ids.ts";
import type { SectionId } from "./uistate.ts";

export type HotkeyGroup = "Panels" | "Agents" | "Settings";
type HotkeyAction = { id: HotkeyActionId; label: string; group: HotkeyGroup; combo: string; section?: SectionId };

/** Option+1 to Option+9 select roster seats 1 to 9. Matched by `comboOf` on the key's code, since macOS composes Option+key. */
export const ROSTER_SEAT_COMBOS = ["Alt+1", "Alt+2", "Alt+3", "Alt+4", "Alt+5", "Alt+6", "Alt+7", "Alt+8", "Alt+9"] as const;

/** Keys that are not rebindable. The Settings Hotkeys list shows them under their group, so the whole keyboard is in one place. */
export const FIXED_KEYS: { group: HotkeyGroup; label: string; keys: string[] }[] = [
  { group: "Panels", label: "Open page 1 to 9 in the Navigator list", keys: ["1", "9"] },
  { group: "Panels", label: "Move between collection icons in the strip", keys: ["↑", "↓"] },
  { group: "Agents", label: "Earlier and later prompts in the message box", keys: ["↑", "↓"] },
  { group: "Agents", label: "Stop the Talk agent from anywhere; with text selected it copies instead", keys: ["⌃C"] },
  { group: "Agents", label: "The crew: pick a seat by number, from anywhere", keys: [showCombo(ROSTER_SEAT_COMBOS[0]).join(""), "…", showCombo(ROSTER_SEAT_COMBOS.at(-1)!).join("")] },
  { group: "Agents", label: "The crew: move between cards", keys: ["←", "→"] },
  { group: "Agents", label: "Close the crew or Settings; stop the agent when nothing is open", keys: ["Esc"] },
];

/** Every rebindable action with its default combo. Overrides live in .swf/ui.json under `hotkeys`. */
export const ACTIONS: HotkeyAction[] = [
  { id: "panel-list", label: "Open or close the Navigator", group: "Panels", combo: "[" },
  { id: "panel-page", label: "Open or close the Detail", group: "Panels", combo: "\\" },
  { id: "panel-agent", label: "Open or close Talk", group: "Panels", combo: "]" },
  { id: "panel-deck", label: "Raise or lower the Deck", group: "Panels", combo: "d" },
  { id: "page-unfocus", label: "Close the shown document", group: "Panels", combo: "`" },
  { id: "agent-message", label: "Message the agent", group: "Agents", combo: "/" },
  { id: "agent-next", label: "Next agent in the crew", group: "Agents", combo: "Cmd+ArrowDown" },
  { id: "agent-prev", label: "Previous agent in the crew", group: "Agents", combo: "Cmd+ArrowUp" },
  { id: "agent-stop", label: "Stop the agent", group: "Agents", combo: "Cmd+." },
  { id: "agent-compact", label: "Compact context", group: "Agents", combo: "Cmd+Shift+k" },
  { id: "room-team", label: "Open the team room in Talk", group: "Agents", combo: "#" },
  { id: "settings-open", label: "Settings", group: "Settings", combo: "," },
  { id: "section-agent", label: "Identity", group: "Settings", combo: "s", section: "agent" },
  { id: "section-context", label: "Context", group: "Settings", combo: "c", section: "context" },
  { id: "section-model", label: "Model", group: "Settings", combo: "m", section: "model" },
  { id: "section-prompt", label: "Prompt", group: "Settings", combo: "p", section: "prompt" },
  { id: "section-cron", label: "Cron", group: "Settings", combo: "r", section: "cron" },
  { id: "section-harness", label: "Tools & extensions", group: "Settings", combo: "e", section: "harness" },
  { id: "section-team", label: "Members", group: "Settings", combo: "v", section: "team" },
  { id: "section-theme", label: "Appearance", group: "Settings", combo: "h", section: "theme" },
  { id: "section-chrome", label: "Layout", group: "Settings", combo: "?", section: "chrome" },
  { id: "section-keys", label: "Keys", group: "Settings", combo: "k", section: "keys" },
];

/**
 * The combo string of a key event: "Cmd+." (Cmd or Ctrl), "Alt+x", "[", "?". Letters are lower case. With Alt held, a letter or
 * digit is read from its physical key (`code`), since macOS turns Option+k into "˚" in `key`.
 */
export function comboOf(event: KeyboardEvent): string {
  const physical = event.altKey ? /^(?:Key([A-Z])|(Digit[0-9]))$/.exec(event.code) : null;
  const key = physical ? (physical[1]?.toLowerCase() ?? physical[2]!.slice(5)) : event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (["Meta", "Control", "Alt", "Shift"].includes(key)) return "";
  const mods = `${event.metaKey || event.ctrlKey ? "Cmd+" : ""}${event.altKey ? "Alt+" : ""}`;
  const shift = event.shiftKey && (key.length > 1 || /[a-z]/.test(key)) ? "Shift+" : "";
  return `${mods}${shift}${key}`;
}

/**
 * The Ctrl-C stop chord. Ctrl only: Cmd-C stays copy on every platform, and Ctrl-C with text selected copies. `selection` is
 * the selected text of the page or of the focused box (see `selectedText`). The chord is a stop only: the caller decides
 * whether an agent is busy.
 */
export function isStopChord(event: KeyboardEvent, selection: string): boolean {
  return event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "c" && selection === "";
}

/** The text selected on the page, or inside a focused text box (a box's selection is not in `getSelection()`). */
export function selectedText(target: EventTarget | null): string {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    const { selectionStart, selectionEnd } = target;
    if (selectionStart !== null && selectionEnd !== null && selectionStart !== selectionEnd) return target.value.slice(selectionStart, selectionEnd);
  }
  return window.getSelection()?.toString() ?? "";
}

export function combos(overrides: Partial<Record<string, string>> | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const action of ACTIONS) map.set(overrides?.[action.id] ?? action.combo, action.id);
  return map;
}

export function comboFor(id: string, overrides: Partial<Record<string, string>> | undefined): string {
  return overrides?.[id] ?? ACTIONS.find((action) => action.id === id)?.combo ?? "";
}

/** Display form of a combo: Cmd+ArrowUp becomes ⌘ ↑. */
export function showCombo(combo: string): string[] {
  const symbol: Record<string, string> = { Cmd: "⌘", Shift: "⇧", Alt: "⌥", Escape: "Esc", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Enter: "↵" };
  return combo.split("+").map((part) => symbol[part] ?? part);
}
