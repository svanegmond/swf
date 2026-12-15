import { useEffect, useMemo, useRef, useState } from "react";
import { AGENT_SURFACE_TOPIC, AGENT_SURFACE_VIEW_ID, type GitChange } from "../../../shared/protocol.ts";
import { Floating, MenuList } from "../model/floating.tsx";
import { buildTree, compareNodes, workspaceParentPath, type FileNode, uploadFiles } from "../files.ts";
import { type ViewerSelection, isSelectedDiff, isSelectedFile } from "../viewer/model.ts";
import { entriesInScope, type TreeScope } from "../navigator/scope.ts";
import { activeMode, enabledModes, SIDEBAR_MODES } from "../navigator/sidebar.ts";
import { fileMtime, isUnread, unreadCountInScope, type LastSeen } from "../navigator/unread.ts";
import { store, useApp, useConfig } from "../store.ts";
import { ago, Icon } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";

type SidebarView = { id: string; label: string; scope: TreeScope | undefined };

function useSidebar(): { views: readonly SidebarView[]; view: SidebarView } {
  const config = useConfig("ui")?.sidebar;
  const ui = useUi();
  const views: SidebarView[] = enabledModes(config).map((id) => ({ id, ...SIDEBAR_MODES[id] }));
  const mode = activeMode(ui.sidebarMode, config);
  return { views, view: views.find((view) => view.id === mode)! };
}

const INDENT = 12;

const unread = (node: FileNode, lastSeen: LastSeen, mtimes: Record<string, number>, selection: ViewerSelection) =>
  node.entry !== undefined && isUnread(lastSeen, mtimes, node.entry, selection);

function anyUnread(node: FileNode, lastSeen: LastSeen, mtimes: Record<string, number>, selection: ViewerSelection): boolean {
  if (unread(node, lastSeen, mtimes, selection)) return true;
  return [...node.children.values()].some((child) => anyUnread(child, lastSeen, mtimes, selection));
}

function Branch({ node, depth, now }: { node: FileNode; depth: number; now: number }) {
  const app = useApp();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const entries = [...node.children.values()].sort(compareNodes);
  const toggle = (path: string, expanded: boolean) => {
    if (!expanded) void store.refreshWorkspace(path);
    setOpen({ ...open, [path]: !expanded });
  };
  return (
    <>
      {entries.map((child) => {
        if (child.kind === "dir") {
          const hasDot = anyUnread(child, app.lastSeen, app.fileMtimes, app.selection);
          const expanded = open[child.path] === true;
          return (
            <div key={child.path} data-folder-wrap={child.path}>
              <button
                className="folder-row"
                style={{ paddingLeft: 8 + depth * INDENT }}
                data-folder={child.path}
                onClick={() => toggle(child.path, expanded)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void uploadFiles(event.dataTransfer.files, child.path);
                }}
              >
                <span style={{ display: "inline-flex", transform: expanded ? "rotate(90deg)" : "none" }}>
                  <Icon name="chevron" size={12} />
                </span>
                {child.name}
                {hasDot && <span className="dot" data-unread="folder" style={{ marginLeft: "auto" }} />}
              </button>
              {expanded && <Branch node={child} depth={depth + 1} now={now} />}
            </div>
          );
        }
        const dot = unread(child, app.lastSeen, app.fileMtimes, app.selection);
        const updated = fileMtime(app.fileMtimes, child.path);
        return (
          <button
            key={child.path}
            className={`page-row${isSelectedFile(app.selection, child.path) ? " active" : ""}`}
            style={{ paddingLeft: 8 + depth * INDENT }}
            data-page={child.path}
            data-kind="file"
            onClick={() => store.open({ kind: "file", path: child.path })}
          >
            <span className="top">
              <span className="file-mark">
                <Icon name="file" size={14} />
              </span>
              <span className="page-title">{child.name}</span>
              {updated !== undefined && <span className="page-meta">{ago(updated, now)}</span>}
              {dot && <span className="dot" data-unread={child.path} title="changed since you last viewed" />}
            </span>
          </button>
        );
      })}
    </>
  );
}

/** The Agent surface, pinned at the top while an agent has pushed one; a dot says it was pushed since you looked. */
function SurfaceRow() {
  const app = useApp();
  if (app.topics[AGENT_SURFACE_TOPIC] === undefined) return null;
  const active = app.selection.kind === "view" && app.selection.id === AGENT_SURFACE_VIEW_ID;
  return (
    <button type="button" className={`page-row pinned${active ? " active" : ""}`} data-surface-row onClick={() => store.open({ kind: "view", id: AGENT_SURFACE_VIEW_ID })}>
      <span className="top">
        <span className="file-mark"><Icon name="spark" size={14} /></span>
        <span className="page-title">Agent surface</span>
        {app.surfaceUnread && <span className="dot" data-unread="surface" title="pushed since you last viewed" />}
      </span>
    </button>
  );
}

function statusLabel(status: string): string {
  return status.replace(/ /g, "");
}

function ChangedList() {
  const app = useApp();
  const [changes, setChanges] = useState<GitChange[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    store
      .rpc<{ changes: GitChange[] }>("workspace_git_status")
      .then((data) => {
        if (cancelled) return;
        setChanges(data.changes);
        setError("");
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setChanges([]);
        setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [app.entries, app.connected]);

  return (
    <div className="list-body" data-changed-files>
      {error && <div className="changed-note">Not a git repository.</div>}
      {!error && changes.length === 0 && <div className="changed-note">No changes.</div>}
      {changes.map((change) => (
        <button
          key={`${change.status}:${change.path}`}
          type="button"
          className={`page-row${isSelectedDiff(app.selection, change.path) ? " active" : ""}`}
          data-diff-path={change.path}
          onClick={() => store.open({ kind: "diff", path: change.path })}
        >
          <span className="top">
            <span className="change-mark">{statusLabel(change.status)}</span>
            <span className="page-title">{change.path}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** Creates a page and opens it in the editor. */
async function createPage(name: string) {
  const title = (name.split("/").pop() ?? name).replace(/\.md$/, "");
  const info = await store.rpc<{ path: string; mtimeMs: number }>("pages_create", { path: name, content: `# ${title}\n\n` });
  const full = `pages/${info.path}`;
  store.markSeen(full, info.mtimeMs);
  store.open({ kind: "file", path: full });
  uiState.set({ newPageOpen: false, editingPath: full });
  await store.refreshWorkspace(workspaceParentPath(full));
}

/** The Files header: title, filter pill (pages / files / changed), the unread pill (mark all read) and the "+" menu. */
export function FilesHeader() {
  const app = useApp();
  const ui = useUi();
  const { views, view } = useSidebar();
  const scope = view.scope;
  const [menu, setMenu] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const unreadCount = scope ? unreadCountInScope(app.lastSeen, app.fileMtimes, app.entries, scope, app.selection) : 0;
  const add = (mode: "page" | "folder") => {
    setMenu(false);
    uiState.set({ newPageOpen: !(ui.newPageOpen && ui.newPageMode === mode), newPageMode: mode });
  };
  return (
    <div className="bar files-header" data-bar="files">
      <span className="bar-label">Files</span>
      {views.length > 1 && (
        <select className="filter-pill" data-field="sidebar-mode" aria-label="Show" value={view.id} onChange={(event) => uiState.setSidebarMode(event.target.value)}>
          {views.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      )}
      <span className="spacer" />
      {unreadCount > 0 && scope && (
        <button type="button" className="unread-pill" data-action="mark-all-read" title="Mark all as read" aria-label={`${unreadCount} unread, mark all as read`} onClick={() => store.markAllSeen(scope)}>
          <span className="dot" /> {unreadCount} <Icon name="check" size={12} />
        </button>
      )}
      {scope && (
        <>
          <button ref={anchor} type="button" className="btn sm icon-btn" data-action="files-add" title="Add" aria-label="Add" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            <Icon name="plus" />
          </button>
          {menu && (
            <Floating anchor={anchor.current} placement="below-end" onClose={() => setMenu(false)} className="chip-menu" label="Add">
              <MenuList label="Add">
                <button type="button" role="menuitem" className="menu-item" data-action="new-page" onClick={() => add("page")}>New page</button>
                <button type="button" role="menuitem" className="menu-item" data-action="new-folder" onClick={() => add("folder")}>New folder</button>
                <button type="button" role="menuitem" className="menu-item" data-action="upload" onClick={() => { setMenu(false); input.current?.click(); }}>Upload…</button>
              </MenuList>
            </Floating>
          )}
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
      )}
    </div>
  );
}

export function FilesList() {
  const app = useApp();
  const ui = useUi();
  const { view } = useSidebar();
  const scope = view.scope;
  const visible = useMemo(() => (scope ? entriesInScope(app.entries, scope) : []), [app.entries, scope]);
  const tree = useMemo(() => {
    const root = buildTree(visible);
    if (!scope || scope === "files") return root;
    return root.children.get("pages") ?? { ...root, children: new Map() };
  }, [visible, scope]);
  const dropDir = scope === "files" ? "" : (scope ?? "");
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!scope || scope === "files") void store.refreshWorkspace("");
    else void store.refreshWorkspace(scope);
  }, [scope, app.connected]);

  const create = async () => {
    const name = path.trim();
    if (name === "") return;
    try {
      if (ui.newPageMode === "folder") {
        await store.rpc("pages_mkdir", { path: name });
        setPath("");
        setError("");
        uiState.set({ newPageOpen: false });
        await store.refreshWorkspace(workspaceParentPath(`pages/${name}`));
        return;
      }
      await createPage(name);
      setPath("");
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="files-list" data-sidebar-mode={view.id}>
      <SurfaceRow />
      {!scope && <ChangedList />}
      {scope && ui.newPageOpen && (
        <div className="new-page">
          <input className="input" autoFocus value={path} placeholder={ui.newPageMode === "folder" ? "folder or folder/subfolder" : "folder/page-name"} data-field="new-page-path" onChange={(event) => setPath(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void create()} />
          <button className="btn primary sm" onClick={() => void create()} disabled={path.trim() === ""} data-action="create-page">
            {ui.newPageMode === "folder" ? "Create folder" : "Create"}
          </button>
          {error && <div className="err" style={{ width: "100%" }}>{error}</div>}
        </div>
      )}
      {scope && (
        <div
          className={`list-body${dropping ? " dropping" : ""}`}
          onDragEnter={(event) => {
            event.preventDefault();
            dragDepth.current += 1;
            setDropping(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => {
            dragDepth.current -= 1;
            if (dragDepth.current <= 0) {
              dragDepth.current = 0;
              setDropping(false);
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            dragDepth.current = 0;
            setDropping(false);
            void uploadFiles(event.dataTransfer.files, dropDir);
          }}
        >
          {visible.length === 0 && (
            <div className="empty">
              <strong>{scope === "files" ? "No files yet" : "No pages"}</strong>
              {scope === "files" ? "Upload one, or add a page with +." : `Pages live under ${scope}/.`}
            </div>
          )}
          <Branch node={tree} depth={0} now={now} />
        </div>
      )}
    </div>
  );
}
