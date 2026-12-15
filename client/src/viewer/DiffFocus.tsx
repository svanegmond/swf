import { useEffect, useState } from "react";
import type { DiffText } from "../../../shared/protocol.ts";
import { store, useApp } from "../store.ts";

function lineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("@@")) return "diff-meta";
  if (line.startsWith("+")) return "diff-add";
  if (line.startsWith("-")) return "diff-del";
  return "";
}

function DiffPatch({ patch }: { patch: string }) {
  const lines = patch.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return (
    <pre className="file-text diff-text" data-diff-patch>
      {lines.map((line, index) => (
        <div key={index} className={lineClass(line)}>
          {line === "" ? " " : line}
        </div>
      ))}
    </pre>
  );
}

export function DiffFocus({ path }: { path: string }) {
  const app = useApp();
  const [patch, setPatch] = useState<string | undefined>();
  const [error, setError] = useState("");

  useEffect(() => {
    setPatch(undefined);
    setError("");
  }, [path]);

  useEffect(() => {
    let cancelled = false;
    store
      .rpc<DiffText>("workspace_git_diff", { path })
      .then((data) => {
        if (cancelled) return;
        setPatch(data.patch);
        setError("");
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [path, app.connected, app.entries]);

  return (
    <div className="focus-inner diff-view" data-diff={path}>
      <div className="focus-head">
        <div className="crumbs">{path}</div>
      </div>
      {error && <div className="err">{error}</div>}
      {patch === "" && (
        <div className="empty" data-diff-empty>
          <strong>No differences</strong>
        </div>
      )}
      {patch && <DiffPatch patch={patch} />}
    </div>
  );
}
