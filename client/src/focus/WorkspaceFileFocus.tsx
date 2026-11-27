import { useEffect, useState } from "react";
import type { WorkspaceRead, WorkspaceText } from "../../../shared/protocol.ts";
import { isSurfaceFilePath, parseAgentSurfacePush } from "../../../shared/protocol.ts";
import { isMarkdownPath, workspaceParentPath } from "../files.ts";
import { Markdown } from "../markdown.tsx";
import { SurfaceDocument } from "../views/agent-surface/SurfaceDocument.tsx";
import { toggleCheckboxAt, workspaceFileUrl } from "../markdown-parse.ts";
import { store, useApp } from "../store.ts";
import { ago } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";
import { focusedEntryMtime } from "./model.ts";

const isText = (file: WorkspaceRead): file is WorkspaceText => !("binary" in file);
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

export function WorkspaceFileFocus({ path }: { path: string }) {
  const app = useApp();
  const ui = useUi();
  const editing = ui.editingPath === path;
  const mtime = focusedEntryMtime(app.selection, app.fileMtimes);
  const [file, setFile] = useState<WorkspaceRead | undefined>();
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [draftPath, setDraftPath] = useState<string | undefined>();
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(
    () => () => {
      uiState.stopEditing(path);
      uiState.set({ fileBinary: false });
    },
    [path],
  );

  useEffect(() => {
    setFile((current) => (current && isText(current) && current.path === path ? current : undefined));
    setError("");
    let cancelled = false;
    store
      .rpc<WorkspaceRead>("workspace_read", { path })
      .then((data) => {
        if (cancelled) return;
        setFile(data);
        setError("");
        uiState.set({ fileBinary: !isText(data) });
        store.markSeen(data.path, data.mtimeMs);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setFile(undefined);
        uiState.set({ fileBinary: false });
        setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [path, mtime, app.connected]);

  const text = file && isText(file) ? file : undefined;
  const binary = file && !isText(file) ? file : undefined;
  const previewSrc = binary && IMAGE_EXT.test(binary.path) ? workspaceFileUrl(binary.path) : undefined;
  const surfaceFile = text && isSurfaceFilePath(path);
  let surfaceDocument: ReturnType<typeof parseAgentSurfacePush> | undefined;
  let surfaceParseError = "";
  if (surfaceFile && text && !editing) {
    try {
      const parsed = parseAgentSurfacePush(JSON.parse(text.content));
      if (parsed) surfaceDocument = parsed;
      else surfaceParseError = "Surface file is not a valid surface document.";
    } catch {
      surfaceParseError = "Surface file is not valid JSON.";
    }
  }

  const writeContent = async (content: string, leaveEditing = false) => {
    try {
      const info = await store.rpc<{ mtimeMs: number }>("workspace_write", { path, content });
      store.markSeen(path, info.mtimeMs);
      setFile({ path, content, mtimeMs: info.mtimeMs, encoding: "utf8" });
      if (leaveEditing) uiState.stopEditing(path);
      await store.refreshWorkspace(workspaceParentPath(path));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const save = async () => {
    if (!text) return;
    await writeContent(draft, true);
  };

  const toggleCheckbox = async (index: number) => {
    if (!text) return;
    const next = toggleCheckboxAt(text.content, index);
    if (next === undefined) return;
    setFile({ ...text, content: next });
    await writeContent(next);
  };

  // Copy during render so the editor's first paint already has the file. An effect fills the box a frame late.
  if (editing && text && draftPath !== path) {
    setDraftPath(path);
    setDraft(text.content);
  } else if (!editing && draftPath !== undefined) {
    setDraftPath(undefined);
  }

  return (
    <div className="focus-inner" data-open-page={path}>
      {error && <div className="err">{error}</div>}
      {text && !editing && (
        <>
          <div className="focus-head">
            <div className="crumbs">{text.path} · updated {ago(text.mtimeMs, now)}</div>
          </div>
          {isMarkdownPath(path) ? (
            <Markdown source={text.content} pagePath={path} onToggleCheckbox={(index) => void toggleCheckbox(index)} />
          ) : surfaceFile ? (
            <>
              {surfaceParseError && <div className="err" data-surface-parse="invalid">{surfaceParseError}</div>}
              {surfaceDocument ? (
                <div data-surface-file={path}><SurfaceDocument document={surfaceDocument} /></div>
              ) : (
                <pre className="file-text" data-surface-raw>{text.content}</pre>
              )}
            </>
          ) : (
            <pre className="file-text">{text.content}</pre>
          )}
        </>
      )}
      {binary && (
        <>
          <div className="focus-head">
            <div className="crumbs">{binary.path} · {binary.size} bytes</div>
          </div>
          {previewSrc ? (
            <img className="focus-image" src={previewSrc} alt={binary.path} data-preview="image" />
          ) : (
            <div className="empty" data-binary={binary.path}>Binary file ({binary.size} bytes).</div>
          )}
        </>
      )}
      {text && editing && (
        <>
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="grow dim small mono">editing {path}</span>
            <button className="btn primary sm" data-action="save-page" onClick={() => void save()}>
              Save
            </button>
            <button className="btn sm" onClick={() => uiState.stopEditing(path)}>
              Cancel
            </button>
          </div>
          <textarea className="textarea editor" value={draft} onChange={(event) => setDraft(event.target.value)} />
        </>
      )}
    </div>
  );
}
