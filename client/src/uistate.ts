import { useSyncExternalStore } from "react";
import type { NarrowPanel } from "./layout.ts";

export type SectionId = "agent" | "context" | "model" | "prompt" | "skills" | "harness" | "team" | "cron" | "theme" | "chrome";

const WIDTHS_KEY = "swf.panelWidths";
const SIDEBAR_KEY = "swf.sidebarMode";
const NARROW_PANEL_KEY = "swf.narrowPanel";
const ROOM_KEY = "swf.room";
const AGENT_ROOTS_STRIP_KEY = "swf.agentRootsStrip";
const SHOW_ARCHIVED_KEY = "swf.showArchived";
const AGENTS_GROUP_COLLAPSED_KEY = "swf.agentsGroupCollapsed";
const LISTS_MIN = 180;
const LISTS_MAX = 520;
const AGENT_MIN = 320;
const AGENT_MAX = 900;

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(n)));
}

function loadWidths(): { lists: number; agent: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}") as { lists?: number; agent?: number };
    return {
      lists: clamp(typeof raw.lists === "number" ? raw.lists : 290, LISTS_MIN, LISTS_MAX),
      agent: clamp(typeof raw.agent === "number" ? raw.agent : 480, AGENT_MIN, AGENT_MAX),
    };
  } catch {
    return { lists: 290, agent: 480 };
  }
}

function loadSidebarMode(): string | undefined {
  try {
    return localStorage.getItem(SIDEBAR_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function loadRoom(): string | undefined {
  try {
    return localStorage.getItem(ROOM_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function loadBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
  } catch {
    // tests / private mode
  }
  return fallback;
}

function loadNarrowPanel(): NarrowPanel {
  try {
    const raw = localStorage.getItem(NARROW_PANEL_KEY);
    if (raw === "lists" || raw === "focus" || raw === "agent") return raw;
  } catch {
    // tests / private mode
  }
  return "focus";
}

/** UI-only state (never sent to the server): which overlays are open, panel visibility, the next-message mode. */
export type UiState = {
  settingsOpen: boolean;
  section: SectionId;
  teamOpen: boolean;
  hidden: { lists: boolean; focus: boolean; agent: boolean };
  newPageOpen: boolean;
  newPageMode: "page" | "folder";
  /** The page open in the editor. A page leaving Focus clears only its own path, so the next page's edit survives. */
  editingPath: string | undefined;
  /** The focused file has no text body, so Edit stays hidden. Not focus identity. */
  fileBinary: boolean;
  mode: "followUp" | "steer";
  widths: { lists: number; agent: number };
  /** an action id waiting for its new key combo in the Hotkeys section */
  capturing: string | undefined;
  /** Last sidebar mode the user picked; `activeMode` decides whether it still applies. */
  sidebarMode: string | undefined;
  /** Which panel fills the shell when the viewport is narrow. Independent of desktop `hidden`. */
  narrowPanel: NarrowPanel;
  /** The room the Room Focus view shows. */
  room: string | undefined;
  /** Quick-nav strip under the agent bar (roster + helper chips). */
  agentRootsStripOpen: boolean;
  /** Include archived branches and helper roots in the Conversations tree and quick-nav. */
  showArchived: boolean;
  /** User collapsed the Agents group in Conversations; attention can reopen it. */
  agentsGroupCollapsed: boolean;
  /** Unsent agent composer text; survives Agent panel unmount (hide/show). */
  composerDraft: string;
};

let state: UiState = {
  settingsOpen: false,
  section: "context",
  teamOpen: false,
  hidden: { lists: false, focus: false, agent: false },
  newPageOpen: false,
  newPageMode: "page",
  editingPath: undefined,
  fileBinary: false,
  mode: "followUp",
  widths: loadWidths(),
  capturing: undefined,
  sidebarMode: loadSidebarMode(),
  narrowPanel: loadNarrowPanel(),
  room: loadRoom(),
  agentRootsStripOpen: loadBool(AGENT_ROOTS_STRIP_KEY, true),
  showArchived: loadBool(SHOW_ARCHIVED_KEY, false),
  agentsGroupCollapsed: loadBool(AGENTS_GROUP_COLLAPSED_KEY, false),
  composerDraft: "",
};
const listeners = new Set<() => void>();

export const uiState = {
  get: () => state,
  set(patch: Partial<UiState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  stopEditing(path: string) {
    if (state.editingPath === path) uiState.set({ editingPath: undefined });
  },
  openSettings(section?: SectionId) {
    uiState.set({ settingsOpen: true, ...(section ? { section } : {}) });
  },
  closeSettings() {
    uiState.set({ settingsOpen: false });
  },
  togglePanel(name: "lists" | "focus" | "agent") {
    uiState.set({ hidden: { ...state.hidden, [name]: !state.hidden[name] } });
  },
  setNarrowPanel(panel: NarrowPanel) {
    if (panel === state.narrowPanel) return;
    uiState.set({ narrowPanel: panel, newPageOpen: false });
    try {
      localStorage.setItem(NARROW_PANEL_KEY, panel);
    } catch {
      // tests / private mode
    }
  },
  setSidebarMode(mode: string) {
    uiState.set({ sidebarMode: mode, newPageOpen: false });
    try {
      localStorage.setItem(SIDEBAR_KEY, mode);
    } catch {
      // tests / private mode
    }
  },
  setRoom(room: string) {
    uiState.set({ room });
    try {
      localStorage.setItem(ROOM_KEY, room);
    } catch {
      // tests / private mode
    }
  },
  setAgentRootsStripOpen(open: boolean) {
    uiState.set({ agentRootsStripOpen: open });
    try {
      localStorage.setItem(AGENT_ROOTS_STRIP_KEY, open ? "1" : "0");
    } catch {
      // tests / private mode
    }
  },
  setShowArchived(show: boolean) {
    uiState.set({ showArchived: show });
    try {
      localStorage.setItem(SHOW_ARCHIVED_KEY, show ? "1" : "0");
    } catch {
      // tests / private mode
    }
  },
  setAgentsGroupCollapsed(collapsed: boolean) {
    uiState.set({ agentsGroupCollapsed: collapsed });
    try {
      localStorage.setItem(AGENTS_GROUP_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      // tests / private mode
    }
  },
  setComposerDraft(text: string) {
    if (text === state.composerDraft) return;
    uiState.set({ composerDraft: text });
  },
  clearComposerDraft() {
    if (state.composerDraft === "") return;
    uiState.set({ composerDraft: "" });
  },
  setWidth(panel: "lists" | "agent", px: number) {
    const next =
      panel === "lists"
        ? { ...state.widths, lists: clamp(px, LISTS_MIN, LISTS_MAX) }
        : { ...state.widths, agent: clamp(px, AGENT_MIN, AGENT_MAX) };
    uiState.set({ widths: next });
    try {
      localStorage.setItem(WIDTHS_KEY, JSON.stringify(next));
    } catch {
      // tests / private mode
    }
  },
};

export function useUi(): UiState {
  return useSyncExternalStore(uiState.subscribe, uiState.get, uiState.get);
}
