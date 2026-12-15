import { useEffect, useReducer, useRef, useState } from "react";
import { comboFor, showCombo } from "./hotkeys.ts";
import { useNarrow } from "./layout.ts";
import { seatStatus, type SeatStatus } from "../../shared/board-status.ts";
import { useTeamState } from "./rooms.ts";
import { conversationRun, useRun } from "./run-state.ts";
import { store, useApp, useConfig } from "./store.ts";
import { useTeam, waitingOn, type Agent } from "./team.ts";
import { uiState, useUi } from "./uistate.ts";
import { useSpendToday } from "./usage.ts";

/** The columns' names, as their toggles, settings and hotkeys say them. */
export const PANEL_LABEL = { lists: "Navigator", focus: "Detail", agent: "Talk" } as const;

type Hotkeys = Partial<Record<string, string>> | undefined;

/** The agent pill: the shown agent's name, then one dot per agent. Busy is not shown here, only who wants you. */
export function AgentPill() {
  const app = useApp();
  const hotkeys = useConfig("ui")?.hotkeys;
  const { agents, selected } = useTeam();
  const team = useTeamState();
  if (agents.length < 2) return null;
  const waiting = waitingOn(agents, team);
  const convOf = (agent: Agent) => agent.conv ?? (agent.handle === "lead" ? app.rootId : undefined);
  return (
    <span className="agent-pill" data-agent-pill style={{ ["--agent" as string]: selected.accent }}>
      <span className="agent-pill-name">{selected.name}</span>
      {agents.map((agent) => {
        const conv = convOf(agent);
        const run = conversationRun(app, conv ?? -1);
        const mark = dotMark(agent.handle === selected.handle, seatStatus(run, waiting[agent.handle]?.decisions ?? 0, team.status[agent.handle]).status, waiting[agent.handle]?.notes ?? 0);
        return (
          <button
            key={agent.handle}
            type="button"
            className="agent-dot"
            data-agent-dot={agent.handle}
            data-selected={mark.filled || undefined}
            data-attention={mark.attention}
            style={{ ["--agent" as string]: agent.accent }}
            title={dotTitle(agent.name, mark)}
            aria-label={dotTitle(agent.name, mark)}
            aria-pressed={mark.filled}
            onClick={() => store.selectAgent(agent.handle)}
          />
        );
      })}
    </span>
  );
}

type DotMark = { filled: boolean; attention: "decision" | "failed" | "note" | undefined };

function dotMark(selected: boolean, glyph: SeatStatus, notes: number): DotMark {
  const attention = glyph === "needs-you" ? "decision" : glyph === "failed" ? "failed" : notes > 0 ? "note" : undefined;
  return { filled: selected, attention };
}

const WHY = { decision: "has a decision for you", failed: "its last run failed", note: "left you a note" } as const;

function dotTitle(name: string, mark: DotMark): string {
  return mark.attention === undefined ? name : `${name} · ${WHY[mark.attention]}`;
}

function busyElsewhere(busyAgents: number, shownBusy: boolean): number | undefined {
  return busyAgents > (shownBusy ? 1 : 0) ? busyAgents : undefined;
}

function runDuration(since: number | undefined, now: number): string | undefined {
  if (since === undefined) return undefined;
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return undefined;
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60 === 0 ? "" : ` ${minutes % 60}m`}`;
}

type RunSeen = Map<number, "idle" | number>;

function noteRun(seen: RunSeen, conv: number, busy: boolean, switched: boolean, now: number): void {
  if (!busy) seen.set(conv, "idle");
  else if (switched) seen.delete(conv);
  else if (seen.get(conv) === "idle") seen.set(conv, now);
}

/** Per conversation: "idle" once this page saw it idle, else when it saw the run begin. The server does not date a run, so one already going at load has no start. */
const runSeen: RunSeen = new Map();

function useRunSince(conv: number, busy: boolean): { since: number | undefined; now: number } {
  const [now, setNow] = useState(Date.now());
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const shown = useRef<number | undefined>(undefined);
  useEffect(() => {
    const switched = shown.current !== conv;
    shown.current = conv;
    noteRun(runSeen, conv, busy, switched, Date.now());
    rerender();
    if (!busy) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [conv, busy]);
  const seen = busy ? runSeen.get(conv) : undefined;
  return { since: typeof seen === "number" ? seen : undefined, now };
}

/** The shown agent's run: its state and how long. Stop is the composer's button (and ⌘.). It never repeats the agent's name; the agent pill beside it says that. */
export function StatePill() {
  const app = useApp();
  const narrow = useNarrow();
  const { agents } = useTeam();
  const { state, busy, conversationId } = useRun();
  const { since, now } = useRunSince(conversationId, busy);
  const tone = state === "idle" ? undefined : state === "offline" || state === "stopped" ? "danger" : "accent";
  const label = state === "offline" ? (app.everConnected ? "reconnecting…" : "connecting…") : state;
  const working = state === "working" || state === "retrying" || state === "compacting";
  const duration = working ? runDuration(since, now) : undefined;
  const busyAgents = agents.filter((agent) => conversationRun(app, agent.conv ?? (agent.handle === "lead" ? app.rootId : -1)).busy).length;
  const elsewhere = busyElsewhere(busyAgents, busy);
  return (
    <>
      <span className="chip state-pill" data-state-pill data-tone={tone} data-status={working ? "busy" : state}>
        <button type="button" className="state-pill-text" title="Open the Board in the Deck" onClick={() => uiState.openDeck("board")}>
          <span className="dot-live" />
          {duration ? `${label} · ${duration}` : label}
        </button>
      </span>
      {elsewhere !== undefined && !narrow && (
        <button type="button" className="chip" data-busy-count title="Show the busy agents on the Board" onClick={() => uiState.openDeck("board")}>
          {elsewhere} busy
        </button>
      )}
    </>
  );
}

/** What the whole factory spent since local midnight, once. The Talk header keeps this agent's own figure. */
export function SpendToday() {
  const narrow = useNarrow();
  const spend = useSpendToday(undefined);
  if (spend === undefined || narrow) return null;
  return (
    <span className="chip" data-spend-total title="Factory spend since midnight">
      ${spend.toFixed(2)} today
    </span>
  );
}

const REGION = { lists: { x: 1, w: 5 }, focus: { x: 6, w: 6 }, agent: { x: 12, w: 5 } } as const;

function PanelIcon({ name }: { name: "lists" | "focus" | "agent" | "deck" }) {
  return (
    <svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="1" y="1" width="16" height="12" rx="2" />
      {name === "deck" ? <rect x="1" y="9" width="16" height="4" fill="currentColor" /> : <rect x={REGION[name].x} y="1" width={REGION[name].w} height="12" fill="currentColor" />}
    </svg>
  );
}

function PanelToggle({ name, hotkeys }: { name: "lists" | "focus" | "agent"; hotkeys: Hotkeys }) {
  const ui = useUi();
  const narrow = useNarrow();
  const id = name === "lists" ? "panel-list" : name === "focus" ? "panel-page" : "panel-agent";
  const label = PANEL_LABEL[name];
  const active = narrow ? ui.narrowPanel === name : !ui.hidden[name];
  const combo = showCombo(comboFor(id, hotkeys)).join("");
  return (
    <button
      type="button"
      className={`btn ghost icon-btn panel-icon${active ? " active" : ""}`}
      data-panel-toggle={name}
      aria-pressed={active}
      aria-label={label}
      onClick={() => (narrow ? uiState.setNarrowPanel(name) : uiState.togglePanel(name))}
      title={`${narrow ? (active ? "Showing" : "Show") : active ? "Hide" : "Show"} ${label} (${combo})`}
    >
      <PanelIcon name={name} />
    </button>
  );
}

function DeckToggle({ hotkeys }: { hotkeys: Hotkeys }) {
  const { deck } = useUi();
  const combo = showCombo(comboFor("panel-deck", hotkeys)).join("");
  return (
    <button
      type="button"
      className={`btn ghost icon-btn panel-icon${deck.open ? " active" : ""}`}
      data-panel-toggle="deck"
      aria-pressed={deck.open}
      aria-label="Deck"
      onClick={() => uiState.setDeck({ open: !deck.open })}
      title={`${deck.open ? "Lower" : "Raise"} the Deck (${combo})`}
    >
      <PanelIcon name="deck" />
    </button>
  );
}

/** Four icons, left to right: Navigator, Detail, Talk, Deck. */
export function PanelToggles({ hotkeys }: { hotkeys: Hotkeys }) {
  return (
    <span className="row panel-toggles" style={{ gap: 2 }}>
      {(["lists", "focus", "agent"] as const).map((name) => (
        <PanelToggle key={name} name={name} hotkeys={hotkeys} />
      ))}
      <DeckToggle hotkeys={hotkeys} />
    </span>
  );
}
