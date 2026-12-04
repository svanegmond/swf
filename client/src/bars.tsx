import { useRef, type ReactNode } from "react";
import { uploadFiles, workspaceParentPath } from "./files.ts";
import { comboFor, showCombo } from "./hotkeys.ts";
import { useFocusTitle } from "./focus/resolve-focus.tsx";
import { CastStrip } from "./focus/CastStrip.tsx";
import { useNarrow } from "./layout.ts";
import { useSidebar } from "./navigator/use-sidebar.ts";
import { hasUnreadInScope } from "./navigator/unread.ts";
import { useRun } from "./run-state.ts";
import { onAgentRootFocus, useBranchTree, useOwningRoot } from "./conversation-nav.ts";
import { store, useApp, useConfig } from "./store.ts";
import { useTeam } from "./team.ts";
import { TeamChip } from "./TeamPicker.tsx";
import { Icon } from "./ui.tsx";
import { uiState, useUi } from "./uistate.ts";
import { useUsage } from "./usage.ts";
import type { UiConfig } from "../../shared/config-types.ts";
import type { BarLane, BarPieceId } from "../../shared/ui-ids.ts";

export type BarName = BarLane;

export const DEFAULT_BARS: Record<BarName, BarPieceId[]> = {
  global: ["team", "title", "nav", "agent-status", "cast", "spacer", "panels", "settings"],
  pages: ["pages-heading", "spacer", "mark-read", "new-folder", "new-page", "upload"],
  center: ["page-title", "spacer", "unselect", "edit", "delete"],
  agent: ["agent-roots-toggle", "new-session", "agent-heading", "context", "compact-or-stop"],
};

/** Every piece that can sit in a bar: its label in the editor and its renderer. */
export const PIECES: Record<BarPieceId, { label: string; render: (ctx: PieceContext) => ReactNode }> = {
  team: { label: "Agent chip", render: () => <TeamChip /> },
  title: { label: "Title", render: ({ ui }) => (<span className="bar-title" data-nav-title><span className="logo" />{ui?.title ?? "Tiny Software Factory"}</span>) },
  nav: {
    label: "Page shortcuts",
    render: ({ ui }) => (
      <>
        {(ui?.nav ?? []).map((item: { label: string; page: string }) => (
          <button key={`${item.label}:${item.page}`} className="btn ghost" data-nav={item.label} onClick={() => store.select({ kind: "file", path: item.page })}>
            {item.label}
          </button>
        ))}
      </>
    ),
  },
  "agent-status": { label: "Agent status", render: () => <AgentStatus /> },
  cast: { label: "Views", render: () => <CastStrip /> },
  spacer: { label: "Spacer", render: () => <span className="spacer" /> },
  cost: { label: "Cost", render: () => <CostChip /> },
  panels: {
    label: "Panel toggles",
    render: ({ hotkeys }) => (
      <span className="row" style={{ gap: 2 }}>
        {(["lists", "focus", "agent"] as const).map((name) => (
          <PanelToggle key={name} name={name} hotkeys={hotkeys} />
        ))}
      </span>
    ),
  },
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
  context: { label: "Context", render: () => <MiniContext /> },
  "pages-heading": { label: "Sidebar heading", render: () => <SidebarHeading /> },
  "mark-read": { label: "Mark all read", render: () => <MarkReadButton /> },
  "new-page": { label: "New page", render: () => <NewPageButton /> },
  "new-folder": { label: "New folder", render: () => <NewPageButton folder /> },
  upload: { label: "Upload", render: () => <UploadButton /> },
  unselect: { label: "Unselect page", render: () => <UnselectButton /> },
  "page-title": { label: "Page title", render: () => <PageTitle /> },
  edit: { label: "Edit page", render: () => <EditButton /> },
  delete: { label: "Delete page", render: () => <DeleteButton /> },
  "agent-heading": { label: "Agent heading", render: () => <AgentHeading /> },
  "agent-roots-toggle": { label: "Root quick nav", render: () => <AgentRootsToggle /> },
  "new-session": { label: "New session", render: ({ hotkeys }) => <NewSessionButton hotkeys={hotkeys} /> },
  compact: { label: "Compact context", render: ({ hotkeys }) => <CompactButton hotkeys={hotkeys} /> },
  stop: { label: "Stop", render: () => <StopButton /> },
  "compact-or-stop": { label: "Compact or stop", render: ({ hotkeys }) => <CompactOrStop hotkeys={hotkeys} /> },
};

export type PieceContext = { ui: UiConfig | undefined; hotkeys: Partial<Record<string, string>> | undefined };

export function useBars(): Record<BarName, BarPieceId[]> {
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

function AgentHeading() {
  const app = useApp();
  const tree = useBranchTree();
  const owning = useOwningRoot(app.activeId);
  const { agents, selected } = useTeam();
  const activeId = app.activeId || app.rootId;
  if (tree && owning && onAgentRootFocus(activeId, app.rootId, owning)) {
    const branch = activeId !== owning.conversationId;
    return (
      <span className="bar-label" data-agent-heading="agent-root" title="Subagent conversation root">
        {branch ? `${owning.label} · branch` : owning.label}
      </span>
    );
  }
  const home = selected.conv ?? app.rootId;
  const name = agents.length > 1 ? selected.name : "Factory";
  if (activeId !== home) {
    return (
      <button type="button" className="bar-label btn sm ghost" data-action="focus-root" onClick={() => store.setActive(home)} title={`Talk to ${name}`}>
        {name}
      </button>
    );
  }
  return <span className="bar-label" data-agent-heading={selected.handle}>{agents.length > 1 ? `${selected.name} · Agent` : "Agent"}</span>;
}

function AgentStatus() {
  const app = useApp();
  const { state } = useRun();
  const { cost } = useUsage();
  const tone = state === "idle" ? undefined : state === "offline" || state === "stopped" ? "danger" : "accent";
  const label = state === "offline" ? (app.everConnected ? "reconnecting…" : "connecting…") : state;
  return (
    <button
      className="chip"
      data-tone={tone}
      data-status={state === "working" || state === "retrying" || state === "compacting" ? "busy" : state}
      title="Open Pulse"
      onClick={() => store.select({ kind: "view", id: "pulse" })}
    >
      <span className="dot-live" />
      {cost === undefined ? label : `${label} · $${cost.toFixed(cost < 1 ? 3 : 2)}`}
    </button>
  );
}

function SidebarHeading() {
  const { views, view } = useSidebar();
  if (views.length < 2) return <span className="bar-label">{view.label}</span>;
  return (
    <select className="bar-label bar-select" data-field="sidebar-mode" aria-label="Sidebar" value={view.id} onChange={(event) => uiState.setSidebarMode(event.target.value)}>
      {views.map(({ id, label }) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );
}

function CostChip() {
  const { cost } = useUsage();
  if (cost === undefined) return null;
  return (
    <button className="chip" data-field="cost-chip" onClick={() => store.select({ kind: "view", id: "pulse" })} title="Session cost on Pulse">
      ${cost.toFixed(cost < 1 ? 3 : 2)}
    </button>
  );
}

function MiniContext() {
  const { context } = useUsage();
  if (!context) return null;
  const percent = context.percent ?? 0;
  return (
    <button className="mini-context" onClick={() => uiState.openSettings("context")} title={`${context.tokens.toLocaleString()} tokens in context`}>
      <span className="track">
        <span className="fill" style={{ width: `${Math.min(100, percent)}%` }} />
      </span>
      {percent}%
    </button>
  );
}

function PanelToggle({ name, hotkeys }: { name: "lists" | "focus" | "agent"; hotkeys: Partial<Record<string, string>> | undefined }) {
  const ui = useUi();
  const narrow = useNarrow();
  const id = name === "lists" ? "panel-list" : name === "focus" ? "panel-page" : "panel-agent";
  const label = name === "lists" ? "Files" : name === "focus" ? "File" : "Agent";
  const active = narrow ? ui.narrowPanel === name : !ui.hidden[name];
  return (
    <button
      className={`btn ghost sm${active ? " active" : ""}`}
      data-panel-toggle={name}
      onClick={() => (narrow ? uiState.setNarrowPanel(name) : uiState.togglePanel(name))}
      title={`${narrow ? (active ? "Showing" : "Show") : active ? "Hide" : "Show"} ${label} (${comboFor(id, hotkeys)})`}
    >
      {label}
    </button>
  );
}

function MarkReadButton() {
  const app = useApp();
  const { scope } = useSidebar().view;
  if (!scope) return null;
  if (!hasUnreadInScope(app.lastSeen, app.fileMtimes, app.entries, scope, app.selection)) return null;
  return (
    <button className="btn sm icon-btn" data-action="mark-all-read" title="Mark all as read" aria-label="Mark all as read" onClick={() => store.markAllSeen(scope)}>
      <Icon name="check" />
    </button>
  );
}

function NewPageButton({ folder }: { folder?: boolean }) {
  const ui = useUi();
  if (!useSidebar().view.scope) return null;
  const mode = folder ? "folder" : "page";
  const active = ui.newPageOpen && ui.newPageMode === mode;
  const label = folder ? "New folder" : "New page";
  return (
    <button
      className={`btn sm icon-btn${active ? " active" : ""}`}
      data-action={folder ? "new-folder" : "new-page"}
      title={label}
      aria-label={label}
      onClick={() => uiState.set({ newPageOpen: !active, newPageMode: mode })}
    >
      <Icon name={folder ? "folder" : "plus"} />
    </button>
  );
}

function UploadButton() {
  const input = useRef<HTMLInputElement>(null);
  const { scope } = useSidebar().view;
  if (!scope) return null;
  return (
    <>
      <button className="btn sm icon-btn" data-action="upload" title="Upload" aria-label="Upload" onClick={() => input.current?.click()}>
        <Icon name="upload" />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        data-field="upload"
        style={{ display: "none" }}
        onChange={(event) => {
          const files = event.target.files ? [...event.target.files] : [];
          event.target.value = "";
          void uploadFiles(files, scope === "files" ? "" : scope);
        }}
      />
    </>
  );
}

function UnselectButton() {
  const app = useApp();
  if (app.selection.kind === "none") return null;
  return (
    <button className="btn ghost sm icon-btn" data-action="unselect" title="Unselect" aria-label="Unselect" onClick={() => store.select({ kind: "none" })}>
      <Icon name="close" size={12} />
    </button>
  );
}

function PageTitle() {
  const { title, detail } = useFocusTitle();
  if (!title) return <span className="bar-label">File</span>;
  return (
    <span className="page-title-content" data-page-title>
      <strong>{title}</strong>{detail ? <> <span className="dim mono small">{detail}</span></> : null}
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
          store.select({ kind: "none" });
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

function NewSessionButton({ hotkeys }: { hotkeys: Partial<Record<string, string>> | undefined }) {
  const combo = showCombo(comboFor("agent-new", hotkeys)).join("");
  return (
    <button
      className="btn sm ghost icon-btn"
      data-action="new-session"
      title={`New session (${combo})`}
      aria-label="New session"
      onClick={() => void store.newSession()}
    >
      <Icon name="refresh" />
    </button>
  );
}

function CompactButton({ hotkeys }: { hotkeys: Partial<Record<string, string>> | undefined }) {
  const { conversationId, compacting } = useRun();
  const combo = showCombo(comboFor("agent-compact", hotkeys)).join("");
  return (
    <button
      className="btn sm ghost icon-btn lg"
      data-action="compact"
      disabled={compacting}
      title={compacting ? "Compacting…" : `Compact context (${combo})`}
      aria-label="Compact context"
      onClick={() => void store.rpc("context_compact", { conv: conversationId })}
    >
      <Icon name="compact" />
    </button>
  );
}

function StopButton() {
  if (!useRun().busy) return null;
  return (
    <button className="btn sm danger icon-btn" data-action="stop" onClick={() => store.abort()} title="Stop (⌘.)" aria-label="Stop">
      <Icon name="stop" />
    </button>
  );
}

function AgentRootsToggle() {
  const app = useApp();
  const ui = useUi();
  const tree = useBranchTree();
  const { agents } = useTeam();
  const hasHelpers = tree !== undefined && tree.roots.some((root) => root.conversationId !== app.rootId && root.spawnParentId !== undefined && (ui.showArchived || !root.archived));
  if (agents.length < 2 && !hasHelpers) return null;
  const open = ui.agentRootsStripOpen;
  return (
    <button
      type="button"
      className={`btn sm ghost icon-btn${open ? " active" : ""}`}
      data-action="toggle-agent-roots-strip"
      title={open ? "Hide roster strip" : "Show roster strip"}
      aria-label="Toggle roster strip"
      aria-pressed={open}
      onClick={() => uiState.setAgentRootsStripOpen(!open)}
    >
      <Icon name="tasks" />
    </button>
  );
}

function CompactOrStop({ hotkeys }: { hotkeys: Partial<Record<string, string>> | undefined }) {
  const run = useRun();
  if (run.busy) return <StopButton />;
  return <CompactButton hotkeys={hotkeys} />;
}
