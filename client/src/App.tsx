import { useEffect, useRef, useState } from "react";
import { THEMES } from "../../shared/themes.ts";
import { TYPEFACES } from "../../shared/typefaces.ts";
import { Bar } from "./bars.tsx";
import { ACTIONS, combos, comboOf, isStopChord, ROSTER_SEAT_COMBOS, selectedText } from "./hotkeys.ts";
import type { HotkeyActionId } from "../../shared/ui-ids.ts";
import { AgentPanel } from "./panels/AgentPanel.tsx";
import { Deck } from "./deck/Deck.tsx";
import { ViewerPanel } from "./panels/ViewerPanel.tsx";
import { flatPagePathsFromMtimes } from "./files.ts";
import { NavigatorPanel } from "./panels/NavigatorPanel.tsx";
import { CollectionPopover } from "./collections/CollectionDetail.tsx";
import { switchAgent } from "./collections/crew-switch.ts";
import { SettingsModal } from "./settings/Modal.tsx";
import { useNarrow } from "./layout.ts";
import { runningConversationIds, useRun } from "./run-state.ts";
import { store, useApp, useConfig } from "./store.ts";
import { chromeFor, EMPTY_BADGE_LATCH, stepBadge, type TabBadge } from "./tab-badge.ts";
import { uiState, useUi } from "./uistate.ts";
import { BrowseModels } from "./model/BrowseModels.tsx";
import { useTeam } from "./team.ts";
import { openRoom, useTalkRoom } from "./rooms.ts";
import { TEAM_ROOM } from "../../shared/team.ts";

/** Drag handle on the edge of Crew (its right) or Talk (its left, so dragging left widens it); persists that panel's width via uiState.setWidth. */
function Splitter({ panel }: { panel: "lists" | "agent" }) {
  return (
    <div
      className="splitter"
      data-resize={panel}
      role="separator"
      aria-orientation="vertical"
      aria-label={panel === "lists" ? "Resize Navigator" : "Resize Talk"}
      onPointerDown={(event) => {
        event.preventDefault();
        const startX = event.clientX;
        const start = uiState.get().widths[panel];
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        target.classList.add("dragging");
        const onMove = (move: PointerEvent) => {
          const dx = (move.clientX - startX) * (panel === "agent" ? -1 : 1);
          uiState.setWidth(panel, start + dx);
        };
        const onUp = () => {
          target.classList.remove("dragging");
          target.releasePointerCapture(event.pointerId);
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      }}
    />
  );
}

/**
 * Themes and typefaces are CSS variables: switching one only swaps the variables on <html>; no code, no reload. A selected
 * member's accent replaces the theme's for the whole chrome.
 */
function useTheme() {
  const ui = useConfig("ui");
  const { selected } = useTeam();
  const accent = selected.member === undefined ? undefined : selected.accent;
  useEffect(() => {
    if (!ui) return;
    const vars = {
      ...THEMES[ui.theme].vars,
      ...TYPEFACES[ui.typeface ?? "system"].vars,
      ...(accent === undefined ? {} : { "--accent": accent, "--accent-soft": `color-mix(in srgb, ${accent} 16%, transparent)` }),
    };
    const root = document.documentElement;
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    root.dataset.theme = ui.theme;
    return () => {
      for (const name of Object.keys(vars)) root.style.removeProperty(name);
    };
  }, [ui?.theme, ui?.typeface, accent]);
}

function paintTabBadge(title: string, badge: TabBadge): void {
  const view = chromeFor(title, badge);
  document.title = view.title;
  const existing = document.getElementById("swf-tab-badge");
  if (view.faviconHref === undefined) {
    existing?.remove();
    return;
  }
  const link = existing instanceof HTMLLinkElement ? existing : document.createElement("link");
  if (!(existing instanceof HTMLLinkElement)) existing?.remove();
  link.id = "swf-tab-badge";
  link.rel = "icon";
  link.type = "image/svg+xml";
  link.href = view.faviconHref;
  if (!link.isConnected) document.head.append(link);
}

function useTabBadge() {
  const title = useConfig("ui")?.title;
  const runningKey = runningConversationIds(useApp().convs).join(",");
  const latch = useRef(EMPTY_BADGE_LATCH);
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const sync = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  useEffect(() => {
    const runningIds = runningKey.length === 0 ? [] : runningKey.split(",").map(Number);
    const stepped = stepBadge(latch.current, { runningIds, hidden });
    latch.current = stepped.latch;
    if (title !== undefined) paintTabBadge(title, stepped.badge);
  }, [runningKey, hidden, title]);
}

const CONVERSATION_ACTIONS: ReadonlySet<string> = new Set<HotkeyActionId>(["agent-stop", "agent-compact"]);

function actionApplies(action: string, roomShown: boolean): boolean {
  return !(roomShown && CONVERSATION_ACTIONS.has(action));
}

export function App() {
  useTheme();
  useTabBadge();
  const ui = useConfig("ui");
  const app = useApp();
  const state = useUi();
  const narrow = useNarrow();
  const { busy, conversationId } = useRun();
  const { agents, selected } = useTeam();
  const team = agents.length > 1;
  const roomShown = useTalkRoom() !== undefined;
  const input = useRef<HTMLTextAreaElement>(null);
  // the handler reads current values through a ref so it never goes stale
  const live = useRef({ busy, conversationId, ui, fileMtimes: app.fileMtimes, state, narrow, team, roomShown, agents, selected });
  live.current = { busy, conversationId, ui, fileMtimes: app.fileMtimes, state, narrow, team, roomShown, agents, selected };

  // Opening a document on a phone jumps to the Viewer so it is visible.
  const lastSelection = useRef(app.selection);
  useEffect(() => {
    if (!narrow) {
      lastSelection.current = app.selection;
      return;
    }
    if (lastSelection.current !== app.selection && app.selection.kind !== "none") {
      uiState.setNarrowPanel("focus");
    }
    lastSelection.current = app.selection;
  }, [app.selection, narrow]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { busy, conversationId, ui, state, narrow, team, roomShown, agents, selected } = live.current;
      if (state.capturing) return; // the Hotkeys section is waiting for a key
      if (isStopChord(event, selectedText(event.target))) {
        event.preventDefault();
        if (busy && actionApplies("agent-stop", roomShown)) store.abort();
        return;
      }
      const combo = comboOf(event);
      if (combo === "") return;
      const target = event.target as HTMLElement;
      const typing = target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.tagName === "SELECT";
      if (combo === "Escape") {
        if (state.settingsOpen) uiState.closeSettings();
        else if (typing) target.blur();
        else if (busy && actionApplies("agent-stop", roomShown)) store.abort();
        return;
      }
      const action = combos(ui?.hotkeys).get(combo);
      const cmd = combo.startsWith("Cmd+");
      const alt = combo.startsWith("Alt+");
      // Option chords act while typing too: the composer keeps its text, the chord's character never lands in it.
      if (typing && !cmd && !alt) return;
      if (!cmd && !alt && (event.metaKey || event.ctrlKey)) return;
      const seat = ROSTER_SEAT_COMBOS.indexOf(combo as (typeof ROSTER_SEAT_COMBOS)[number]);
      if (seat >= 0) {
        event.preventDefault();
        if (team && agents[seat]) {
          const moved = switchAgent(agents[seat]!.handle);
          if (moved !== undefined && narrow) uiState.setNarrowPanel("lists");
        }
        return;
      }
      if (action) {
        event.preventDefault();
        if (!actionApplies(action, roomShown)) return;
        switch (action) {
          case "panel-list": return narrow ? uiState.setNarrowPanel("lists") : uiState.togglePanel("lists");
          case "panel-page": return narrow ? uiState.setNarrowPanel("focus") : uiState.togglePanel("focus");
          case "panel-agent": return narrow ? uiState.setNarrowPanel("agent") : uiState.togglePanel("agent");
          case "panel-deck": return uiState.setDeck({ open: !state.deck.open });
          case "page-unfocus": return store.close();
          case "agent-message":
            if (narrow) uiState.setNarrowPanel("agent");
            return void input.current?.focus();
          case "agent-stop": return void (busy && store.abort());
          case "agent-compact": return void store.compact(conversationId);
          case "agent-next":
          case "agent-prev": {
            if (state.settingsOpen || agents.length < 2) return;
            const step = action === "agent-next" ? 1 : -1;
            const at = agents.findIndex((agent) => agent.handle === selected.handle);
            return void switchAgent(agents[(at + step + agents.length) % agents.length]!.handle);
          }
          case "room-team": return void (team && openRoom(TEAM_ROOM));
          case "settings-open": return state.settingsOpen ? uiState.closeSettings() : uiState.openSettings();
          default: {
            const section = ACTIONS.find((candidate) => candidate.id === action)?.section;
            if (section) uiState.openSettings(section);
            return;
          }
        }
      }
      if (!typing && /^[1-9]$/.test(combo)) {
        const path = flatPagePathsFromMtimes(live.current.fileMtimes)[Number(combo) - 1];
        if (path) store.open({ kind: "file", path });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const allowed = {
    lists: ui?.panels?.lists !== false,
    focus: ui?.panels?.focus !== false,
    agent: ui?.panels?.agent !== false,
  };
  let showLists = !state.hidden.lists && allowed.lists;
  let showFocus = !state.hidden.focus && allowed.focus;
  let showAgent = !state.hidden.agent && allowed.agent;
  if (narrow) {
    const pick = allowed[state.narrowPanel] ? state.narrowPanel : allowed.focus ? "focus" : allowed.lists ? "lists" : "agent";
    showLists = pick === "lists";
    showFocus = pick === "focus";
    showAgent = pick === "agent";
  }

  return (
    <div className={`app${narrow ? " narrow" : ""}`} data-narrow={narrow || undefined}>
      <Bar name="global" />
      <main className="panels">
        {showLists && <NavigatorPanel />}
        {!narrow && showLists && (showFocus || showAgent) && <Splitter panel="lists" />}
        <div className="work">
          <div className="work-row">
            {showFocus && <ViewerPanel />}
            {!narrow && showAgent && showFocus && <Splitter panel="agent" />}
            {showAgent && <AgentPanel inputRef={input} />}
          </div>
          <Deck />
        </div>
      </main>
      <CollectionPopover />
      {state.settingsOpen && <SettingsModal />}
      <BrowseModels />
    </div>
  );
}
