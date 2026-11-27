import { useEffect, useRef, useState } from "react";
import { Bar } from "./bars.tsx";
import { ACTIONS, combos, comboOf } from "./hotkeys.ts";
import { AgentPanel } from "./panels/AgentPanel.tsx";
import { FocusPanel } from "./panels/FocusPanel.tsx";
import { flatMarkdownPathsFromMtimes } from "./files.ts";
import { ListsPanel } from "./panels/ListsPanel.tsx";
import { SettingsModal } from "./settings/Modal.tsx";
import { useNarrow } from "./layout.ts";
import { runningConversationIds, useRun } from "./run-state.ts";
import { store, useApp, useConfig, useTopic } from "./store.ts";
import { chromeFor, EMPTY_BADGE_LATCH, stepBadge, type TabBadge } from "./tab-badge.ts";
import { uiState, useUi } from "./uistate.ts";
import { BrowseModels } from "./model/BrowseModels.tsx";
import { useTeam } from "./team.ts";

/** Drag handle between panels; persists width via uiState.setWidth. */
function Splitter({ panel }: { panel: "lists" | "agent" }) {
  return (
    <div
      className="splitter"
      data-resize={panel}
      role="separator"
      aria-orientation="vertical"
      aria-label={panel === "lists" ? "Resize files panel" : "Resize agent panel"}
      onPointerDown={(event) => {
        event.preventDefault();
        const startX = event.clientX;
        const start = uiState.get().widths[panel];
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        target.classList.add("dragging");
        const onMove = (move: PointerEvent) => {
          const dx = move.clientX - startX;
          uiState.setWidth(panel, panel === "lists" ? start + dx : start - dx);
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

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Themes are CSS variables: switching one only swaps the variables on <html>; no code, no reload. A selected member's
 * accent replaces the theme's for the whole chrome.
 */
function useTheme() {
  const ui = useConfig<any>("ui");
  const themes = useConfig<Record<string, { vars: Record<string, string> }>>("themes");
  const { selected } = useTeam();
  const accent = selected.member === undefined ? undefined : selected.accent;
  useEffect(() => {
    if (!ui || !themes) return;
    const vars = {
      ...(themes[ui.theme]?.vars ?? themes.default?.vars ?? {}),
      ...(accent === undefined ? {} : { "--accent": accent, "--accent-soft": `color-mix(in srgb, ${accent} 16%, transparent)` }),
    };
    const root = document.documentElement;
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    root.dataset.theme = ui.theme;
    return () => {
      for (const name of Object.keys(vars)) root.style.removeProperty(name);
    };
  }, [ui?.theme, themes, accent]);
}

function paintTabBadge(badge: TabBadge): void {
  const view = chromeFor(document.title, badge);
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
    paintTabBadge(stepped.badge);
  }, [runningKey, hidden]);
}

export function App() {
  useTheme();
  useTabBadge();
  const ui = useConfig<any>("ui");
  const app = useApp();
  const state = useUi();
  const narrow = useNarrow();
  const { busy, conversationId } = useRun();
  const team = useTeam().agents.length > 1;
  const input = useRef<HTMLTextAreaElement>(null);
  // the handler reads current values through a ref so it never goes stale
  const live = useRef({ busy, conversationId, ui, fileMtimes: app.fileMtimes, state, narrow, team });
  live.current = { busy, conversationId, ui, fileMtimes: app.fileMtimes, state, narrow, team };

  // Opening a page or view on a phone jumps to Focus so the content is visible.
  const lastSelection = useRef(app.selection);
  useEffect(() => {
    if (!narrow) {
      lastSelection.current = app.selection;
      return;
    }
    if (lastSelection.current !== app.selection && (app.selection.kind === "file" || app.selection.kind === "view" || app.selection.kind === "diff")) {
      uiState.setNarrowPanel("focus");
    }
    lastSelection.current = app.selection;
  }, [app.selection, narrow]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { busy, conversationId, ui, state, narrow, team } = live.current;
      const combo = comboOf(event);
      if (combo === "") return;
      if (state.capturing) return; // the Hotkeys section is waiting for a key
      const target = event.target as HTMLElement;
      const typing = target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.tagName === "SELECT";
      if (combo === "Escape") {
        if (state.settingsOpen) uiState.closeSettings();
        else if (typing) target.blur();
        else if (busy) store.abort();
        return;
      }
      const action = combos(ui?.hotkeys).get(combo);
      const cmd = combo.startsWith("Cmd+");
      if (typing && !cmd) return;
      if (!cmd && (event.metaKey || event.ctrlKey || event.altKey)) return;
      if (action) {
        event.preventDefault();
        switch (action) {
          case "panel-list": return narrow ? uiState.setNarrowPanel("lists") : uiState.togglePanel("lists");
          case "panel-page": return narrow ? uiState.setNarrowPanel("focus") : uiState.togglePanel("focus");
          case "panel-agent": return narrow ? uiState.setNarrowPanel("agent") : uiState.togglePanel("agent");
          case "page-unfocus": return store.select({ kind: "none" });
          case "agent-message":
            if (narrow) uiState.setNarrowPanel("agent");
            return void input.current?.focus();
          case "agent-stop": return void (busy && store.abort());
          case "agent-queue": return uiState.set({ mode: state.mode === "steer" ? "followUp" : "steer" });
          case "agent-new": return void store.newSession();
          case "agent-compact": return void store.rpc("context_compact", { conv: conversationId });
          case "team-picker": return void (team && uiState.set({ teamOpen: true }));
          case "settings-open": return state.settingsOpen ? uiState.closeSettings() : uiState.openSettings();
          default: {
            const section = ACTIONS.find((candidate) => candidate.id === action)?.section;
            if (section) uiState.openSettings(section);
            return;
          }
        }
      }
      if (!typing && /^[1-9]$/.test(combo)) {
        const path = flatMarkdownPathsFromMtimes(live.current.fileMtimes)[Number(combo) - 1];
        if (path) store.select({ kind: "file", path });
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
        {showLists && <ListsPanel />}
        {!narrow && showLists && (showFocus || showAgent) && <Splitter panel="lists" />}
        {showFocus && <FocusPanel />}
        {!narrow && showAgent && showFocus && <Splitter panel="agent" />}
        {showAgent && <AgentPanel inputRef={input} />}
      </main>
      {state.settingsOpen && <SettingsModal />}
      <BrowseModels />
    </div>
  );
}
