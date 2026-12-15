import { useSyncExternalStore } from "react";
import { isDeckTab, type DeckTabId } from "./deck/tabs.ts";
import type { NarrowPanel } from "./layout.ts";

/** A Settings page. settings/sections.ts places each in the rail. */
export type SectionId = "agent" | "context" | "model" | "prompt" | "skills" | "harness" | "team" | "cron" | "behaviour" | "safety" | "deploy" | "all" | "theme" | "chrome" | "keys";

const WIDTHS_KEY = "swf.panelWidths";
const SIDEBAR_KEY = "swf.sidebarMode";
const COLLECTION_KEY = "swf.collection";
const AGENT_COLLECTIONS_KEY = "swf.agentCollections";
const NARROW_PANEL_KEY = "swf.narrowPanel";
const ROOM_KEY = "swf.room";
const SHOW_ARCHIVED_KEY = "swf.showArchived";
const DECK_KEY = "swf.deck";
const SHOW_FINISHED_KEY = "swf.board.showFinished";
const LISTS_MIN = 180;
const LISTS_MAX = 520;
const AGENT_MIN = 320;
const AGENT_MAX = 900;
const DECK_MIN = 140;
const DECK_MAX = 900;

type DeckState = { open: boolean; tab: DeckTabId; height: number };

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

function loadCollection(): string | undefined {
  try {
    return localStorage.getItem(COLLECTION_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function loadAgentCollections(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(AGENT_COLLECTIONS_KEY) ?? "{}");
    return typeof raw === "object" && raw !== null ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
  } catch {
    return {};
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

function loadDeck(): DeckState {
  const fallback: DeckState = { open: false, tab: "board", height: 300 };
  try {
    const raw = JSON.parse(localStorage.getItem(DECK_KEY) ?? "{}") as Partial<DeckState>;
    return {
      open: raw.open === true,
      tab: isDeckTab(raw.tab) ? raw.tab : fallback.tab,
      height: clamp(typeof raw.height === "number" ? raw.height : fallback.height, DECK_MIN, DECK_MAX),
    };
  } catch {
    return fallback;
  }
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

/** UI-only state (never sent to the server): which overlays are open, panel visibility. */
type UiState = {
  settingsOpen: boolean;
  section: SectionId;
  hidden: { lists: boolean; focus: boolean; agent: boolean };
  newPageOpen: boolean;
  newPageMode: "page" | "folder";
  /** The page open in the editor. A page leaving the Viewer clears only its own path, so the next page's edit survives. */
  editingPath: string | undefined;
  /** The focused file has no text body, so Edit stays hidden. Not focus identity. */
  fileBinary: boolean;
  widths: { lists: number; agent: number };
  /** an action id waiting for its new key combo in the Hotkeys section */
  capturing: string | undefined;
  /** Last sidebar mode the user picked; `activeMode` decides whether it still applies. */
  sidebarMode: string | undefined;
  /** The Navigator collection picked in the strip; unknown or unset means the first. */
  collection: string | undefined;
  /** Per agent handle, the collection its owner had open in the Navigator when Talk last left it (the Crew switcher restores it). */
  agentCollections: Record<string, string>;
  /** Which panel fills the shell when the viewport is narrow. Independent of desktop `hidden`. */
  narrowPanel: NarrowPanel;
  /** The room the Talk column shows in place of the selected agent's conversation. */
  room: string | undefined;
  /** Include archived branches and helper roots in the Board. */
  showArchived: boolean;
  /** The Board lists finished helpers and branches too, not only live ones and those with news. */
  showFinished: boolean;
  /** The Deck tray under the Viewer and Talk: whether it is raised, its tab, its raised height. */
  deck: DeckState;
  /** Unsent agent composer text; survives Agent panel unmount (hide/show). */
  composerDraft: string;
  /** A range of the draft the Composer selects and focuses once, then clears (Edit on a queued message). */
  composerSelect: { start: number; end: number } | undefined;
};

let state: UiState = {
  settingsOpen: false,
  section: "context",
  hidden: { lists: false, focus: false, agent: false },
  newPageOpen: false,
  newPageMode: "page",
  editingPath: undefined,
  fileBinary: false,
  widths: loadWidths(),
  capturing: undefined,
  sidebarMode: loadSidebarMode(),
  collection: loadCollection(),
  agentCollections: loadAgentCollections(),
  narrowPanel: loadNarrowPanel(),
  room: loadRoom(),
  showArchived: loadBool(SHOW_ARCHIVED_KEY, false),
  showFinished: loadBool(SHOW_FINISHED_KEY, false),
  deck: loadDeck(),
  composerDraft: "",
  composerSelect: undefined,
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
  showPanel(name: "lists" | "focus" | "agent") {
    if (state.hidden[name]) uiState.set({ hidden: { ...state.hidden, [name]: false } });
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
  setCollection(id: string) {
    uiState.set({ collection: id, newPageOpen: false });
    try {
      localStorage.setItem(COLLECTION_KEY, id);
    } catch {
      // tests / private mode
    }
  },
  rememberAgentCollection(handle: string, id: string) {
    if (state.agentCollections[handle] === id) return;
    const agentCollections = { ...state.agentCollections, [handle]: id };
    uiState.set({ agentCollections });
    try {
      localStorage.setItem(AGENT_COLLECTIONS_KEY, JSON.stringify(agentCollections));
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
  setRoom(room: string | undefined) {
    if (room === state.room) return;
    uiState.set({ room });
    try {
      if (room === undefined) localStorage.removeItem(ROOM_KEY);
      else localStorage.setItem(ROOM_KEY, room);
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
  setShowFinished(show: boolean) {
    uiState.set({ showFinished: show });
    try {
      localStorage.setItem(SHOW_FINISHED_KEY, show ? "1" : "0");
    } catch {
      // tests / private mode
    }
  },
  /** Raise or lower the Deck, switch its tab, or resize it; a tab change raises it. */
  setDeck(patch: Partial<DeckState>) {
    const next: DeckState = {
      ...state.deck,
      ...patch,
      ...(patch.height === undefined ? {} : { height: clamp(patch.height, DECK_MIN, DECK_MAX) }),
    };
    uiState.set({ deck: next });
    try {
      localStorage.setItem(DECK_KEY, JSON.stringify(next));
    } catch {
      // tests / private mode
    }
  },
  /** Show one Deck tab, raised. */
  openDeck(tab: DeckTabId) {
    uiState.setDeck({ open: true, tab });
  },
  setComposerDraft(text: string, select?: { start: number; end: number }) {
    if (text === state.composerDraft && select === undefined) return;
    uiState.set({ composerDraft: text, composerSelect: select });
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
