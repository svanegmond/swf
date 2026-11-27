import { useEffect, useMemo, useRef, useState } from "react";
import type { GitChange } from "../../../shared/protocol.ts";
import { Bar } from "../bars.tsx";
import { buildTree, compareNodes, workspaceParentPath, type FileNode, uploadFiles } from "../files.ts";
import { type FocusSelection, isSelectedDiff, isSelectedFile } from "../focus/model.ts";
import { entriesInScope } from "../navigator/scope.ts";
import { fileMtime, isUnread, type LastSeen } from "../navigator/unread.ts";
import { useSidebar } from "../navigator/use-sidebar.ts";
import { store, useApp } from "../store.ts";
import { ago, Icon } from "../ui.tsx";
import { RoomsList } from "./RoomsList.tsx";
import { uiState, useUi } from "../uistate.ts";

const INDENT = 12;

const unread = (node: FileNode, lastSeen: LastSeen, mtimes: Record<string, number>, selection: FocusSelection) =>
  node.entry !== undefined && isUnread(lastSeen, mtimes, node.entry, selection);

function anyUnread(node: FileNode, lastSeen: LastSeen, mtimes: Record<string, number>, selection: FocusSelection): boolean {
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
            onClick={() => store.select({ kind: "file", path: child.path })}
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
          onClick={() => store.select({ kind: "diff", path: change.path })}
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
export async function createPage(name: string) {
  const title = (name.split("/").pop() ?? name).replace(/\.md$/, "");
  const info = await store.rpc<{ path: string; mtimeMs: number }>("pages_create", { path: name, content: `# ${title}\n\n` });
  const full = `pages/${info.path}`;
  store.markSeen(full, info.mtimeMs);
  store.select({ kind: "file", path: full });
  uiState.set({ newPageOpen: false, editingPath: full });
  await store.refreshWorkspace(workspaceParentPath(full));
}

export function ListsPanel() {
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
    <section className="panel lists" data-panel="lists" data-sidebar-mode={view.id} style={{ width: ui.widths.lists }}>
      <Bar name="pages" />
      {view.id === "rooms" ? <RoomsList /> : !scope && <ChangedList />}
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
              {scope === "files" ? "Upload one, or use New page." : `Pages live under ${scope}/.`}
            </div>
          )}
          <Branch node={tree} depth={0} now={now} />
        </div>
      )}
    </section>
  );
}
