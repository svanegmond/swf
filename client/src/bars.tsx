import { useEffect, useRef, useState, type ReactNode } from "react";
import { collectionCrumb, itemUpdatedAt, useCollectionsFeed } from "./collections/use-feed.ts";
import { workspaceParentPath } from "./files.ts";
import { contextLines } from "./context-facts.ts";
import { Floating, MenuList } from "./model/floating.tsx";
import { comboFor, showCombo } from "./hotkeys.ts";
import { changedWhileOpen, selectionChangedAt, selectionCrumb, selectionKey } from "./viewer/model.ts";
import { getView } from "./viewer/view-registry.ts";
import { useNarrow } from "./layout.ts";
import { conversationRun, useRun } from "./run-state.ts";
import { onAgentRootFocus, useBranchTree, useOwningRoot } from "./conversation-nav.ts";
import { store, useApp, useConfig } from "./store.ts";
import { seatStatus } from "../../shared/board-status.ts";
import { useTeam } from "./team.ts";
import { useTeamState } from "./rooms.ts";
import { ago, FactoryMark, Icon } from "./ui.tsx";
import { uiState, useUi } from "./uistate.ts";
import { NavPills } from "./nav-pills.tsx";
import { AgentPill, PanelToggles, SpendToday, StatePill } from "./status-bar.tsx";
import { useSpendToday, useUsage } from "./usage.ts";
import type { UiConfig } from "../../shared/config-types.ts";
import type { BarLane, BarPieceId } from "../../shared/ui-ids.ts";

export type BarName = BarLane;

export const DEFAULT_BARS: Record<BarName, BarPieceId[]> = {
  global: ["title", "nav", "agent-pill", "state-pill", "spacer", "spend-today", "panels", "settings"],
  center: ["crumb", "spacer", "changed", "edit", "delete", "close"],
  agent: ["agent-heading", "context"],
};

/** Every piece that can sit in a bar: its label in the editor and its renderer. */
export const PIECES: Record<BarPieceId, { label: string; render: (ctx: PieceContext) => ReactNode }> = {
  title: { label: "Title", render: ({ ui }) => (<span className="bar-title" data-nav-title><FactoryMark />{ui?.title ?? "Tiny Software Factory"}</span>) },
  nav: {
    label: "Page shortcuts",
    render: ({ ui }) => <NavPills ui={ui} />,
  },
  "agent-pill": { label: "Agent pill", render: () => <AgentPill /> },
  "state-pill": { label: "State pill", render: () => <StatePill /> },
  "spend-today": { label: "Spend today", render: () => <SpendToday /> },
  spacer: { label: "Spacer", render: () => <span className="spacer" /> },
  panels: { label: "Panel toggles", render: ({ hotkeys }) => <PanelToggles hotkeys={hotkeys} /> },
  settings: {
    label: "Settings",
    render: ({ hotkeys }) => (
      <button
        className="btn ghost icon-btn lg"
        data-action="settings"
        onClick={() => uiState.openSettings()}
        title={`Settings (${showCombo(comboFor("settings-open", hotkeys)).join("")})`}
        aria-label="Settings"
      >
        <Icon name="gear" />
      </button>
    ),
  },
  context: { label: "Context", render: ({ hotkeys }) => <MiniContext hotkeys={hotkeys} /> },
  crumb: { label: "Breadcrumb", render: () => <Crumb /> },
  changed: { label: "Changed time", render: () => <ChangedAt /> },
  close: { label: "Close", render: () => <CloseButton /> },
  edit: { label: "Edit page", render: () => <EditButton /> },
  delete: { label: "Delete page", render: () => <DeleteButton /> },
  "agent-heading": { label: "Agent heading", render: () => <AgentHeading /> },
};

type PieceContext = { ui: UiConfig | undefined; hotkeys: Partial<Record<string, string>> | undefined };

function useBars(): Record<BarName, BarPieceId[]> {
  const ui = useConfig("ui");
  return { ...DEFAULT_BARS, ...(ui?.bars ?? {}) };
}

export function Bar({ name, className }: { name: BarName; className?: string }) {
  const ui = useConfig("ui");
  const bars = useBars();
  const ctx: PieceContext = { ui, hotkeys: ui?.hotkeys };
  return (
    <div className={`bar ${name}${className ? ` ${className}` : ""}`} data-bar={name}>
      {bars[name].map((id, index) => {
        return <span key={`${id}-${index}`} style={{ display: "contents" }}>{PIECES[id].render(ctx)}</span>;
      })}
    </div>
  );
}

/** The Talk header: who you are looking at, its state and what it is doing, and what it has spent today. */
function AgentHeading() {
  const app = useApp();
  const tree = useBranchTree();
  const owning = useOwningRoot(app.activeId);
  const { agents, selected } = useTeam();
  const { status } = useTeamState();
  const activeId = app.activeId || app.rootId;
  const run = conversationRun(app, activeId);
  const spend = useSpendToday(activeId);
  const today = spend === undefined ? null : <span className="agent-heading-spend dim" data-spend-today>${spend.toFixed(2)} today</span>;
  if (tree && owning && onAgentRootFocus(activeId, app.rootId, owning)) {
    const branch = activeId !== owning.conversationId;
    return (
      <span className="agent-heading" data-agent-heading="agent-root" title="Helper conversation">
        <strong>{branch ? `${owning.label} · branch` : owning.label}</strong>
        <span className="agent-heading-line dim" data-live-line>{seatStatus(run, 0).line}</span>
        {today}
      </span>
    );
  }
  const home = selected.conv ?? app.rootId;
  const name = agents.length > 1 ? selected.name : "Factory";
  if (activeId !== home) {
    return (
      <span className="agent-heading" data-agent-heading="branch">
        <button type="button" className="btn sm ghost" data-action="focus-root" onClick={() => store.setActive(home)} title={`Back to ${name}`}>
          {name}
        </button>
        <span className="dim">· branch</span>
        <span className="agent-heading-line dim" data-live-line>{seatStatus(run, 0).line}</span>
        {today}
      </span>
    );
  }
  return (
    <span className="agent-heading" data-agent-heading={selected.handle}>
      <strong style={{ color: agents.length > 1 ? selected.accent : undefined }}>{name}</strong>
      <span className="agent-heading-line dim" data-live-line>{seatStatus(run, 0, status[selected.handle]).line}</span>
      {today}
    </span>
  );
}

/** The context gauge. Its menu holds compaction: Compact now, the numbers and thresholds, and the Context settings. */
function MiniContext({ hotkeys }: { hotkeys: Partial<Record<string, string>> | undefined }) {
  const { context } = useUsage();
  const { conversationId, compacting } = useRun();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (!context) return null;
  const percent = context.percent ?? 0;
  const close = () => setOpen(false);
  const combo = showCombo(comboFor("agent-compact", hotkeys)).join("");
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="mini-context"
        data-action="context"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={`${context.tokens.toLocaleString()} tokens in context`}
      >
        <span className="track">
          <span className="fill" style={{ width: `${Math.min(100, percent)}%` }} />
        </span>
        {compacting ? "Compacting…" : `${percent}%`}
      </button>
      {open && (
        <Floating anchor={anchor.current} placement="below-end" onClose={close} className="chip-menu" label="Context">
          <MenuList label="Context">
            <button type="button" role="menuitem" className="menu-item" data-action="compact" disabled={compacting} onClick={() => { close(); void store.compact(conversationId); }}>
              <span className="grow">{compacting ? "Compacting…" : "Compact now"}</span>
              <span className="dim small">{combo}</span>
            </button>
            <div className="menu-sep" />
            <div className="menu-row dim small" data-context-lines>
              <span className="grow">{contextLines(context).map((line) => <div key={line}>{line}</div>)}</span>
            </div>
            <div className="menu-sep" />
            <button type="button" role="menuitem" className="menu-item" data-action="context-settings" onClick={() => { close(); uiState.openSettings("context"); }}>
              Context settings…
            </button>
          </MenuList>
        </Floating>
      )}
    </>
  );
}

/** Where the Detail is: the file's path, the diff's path or the view's title. */
function Crumb() {
  const app = useApp();
  const feed = useCollectionsFeed();
  if (app.selection.kind === "none") return null;
  return <span className="crumbs" data-crumb>{selectionCrumb(app.selection, (id) => getView(id)?.title, (id, item) => collectionCrumb(feed, id, item))}</span>;
}

/** The Detail's close "✕": show nothing. */
function CloseButton() {
  const app = useApp();
  if (app.selection.kind === "none") return null;
  return (
    <button className="btn sm ghost icon-btn" data-action="close-detail" title="Close" aria-label="Close" onClick={() => store.close()}>
      <Icon name="close" />
    </button>
  );
}

/** When the shown document last changed, with a dot once it changed while it was open here. */
function ChangedAt() {
  const app = useApp();
  const [now, setNow] = useState(Date.now());
  const key = selectionKey(app.selection);
  const feed = useCollectionsFeed();
  const changedAt = selectionChangedAt(app, app.selection, (id, item) => itemUpdatedAt(feed, id, item));
  const opened = useRef<{ key: string; at: number | undefined }>({ key, at: changedAt });
  if (opened.current.key !== key) opened.current = { key, at: changedAt };
  else if (opened.current.at === undefined) opened.current.at = changedAt; // the time arrives after the document is read
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  if (changedAt === undefined) return null;
  const moved = changedWhileOpen(opened.current.at, changedAt);
  return (
    <span className="dim small" data-changed-at={changedAt}>
      {moved && <span className="dot" data-changed-while-open aria-label="changed since you looked" />} changed {ago(changedAt, Math.max(now, changedAt))}
    </span>
  );
}

function EditButton() {
  const app = useApp();
  const ui = useUi();
  if (app.selection.kind !== "file" || ui.editingPath === app.selection.path || ui.fileBinary) return null;
  const path = app.selection.path;
  return (
    <button className="btn sm icon-btn" data-action="edit-page" title="Edit" aria-label="Edit" onClick={() => uiState.set({ editingPath: path })}>
      <Icon name="edit" />
    </button>
  );
}

function DeleteButton() {
  const app = useApp();
  const ui = useUi();
  if (app.selection.kind !== "file" || ui.editingPath === app.selection.path) return null;
  const path = app.selection.path;
  return (
    <button
      className="btn sm danger icon-btn"
      data-action="delete-page"
      title="Delete"
      aria-label="Delete"
      onClick={async () => {
        if (!window.confirm(`Delete ${path}?`)) return;
        try {
          await store.rpc("workspace_delete", { path });
          store.close();
          await store.refreshWorkspace(workspaceParentPath(path));
        } catch (error) {
          window.alert((error as Error).message);
        }
      }}
    >
      <Icon name="trash" />
    </button>
  );
}

