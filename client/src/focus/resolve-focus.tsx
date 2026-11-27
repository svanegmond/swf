import type { ReactNode } from "react";
import { useApp } from "../store.ts";
import type { FocusSelection } from "./model.ts";
import { getView } from "./view-registry.ts";
import { DiffFocus } from "./DiffFocus.tsx";
import { WorkspaceFileFocus } from "./WorkspaceFileFocus.tsx";

export type ResolvedFocus = {
  readonly key: string;
  readonly title: string;
  readonly detail?: string;
  readonly body: ReactNode;
};

function EmptyFocus() {
  return (
    <div className="focus-inner">
      <div className="empty">
        <strong>Nothing open</strong>
        Pick a file from the list. Changes show up there with a dot.
      </div>
    </div>
  );
}

function MissingView({ id }: { id: string }) {
  return (
    <div className="focus-inner">
      <div className="empty" data-view-missing={id}>
        <strong>View unavailable</strong>
        {id} is not registered.
      </div>
    </div>
  );
}

function described(selection: FocusSelection): { key: string; title: string; detail?: string; render: () => ReactNode } {
  switch (selection.kind) {
    case "none":
      return { key: "none", title: "", render: () => <EmptyFocus /> };
    case "file": {
      const title = selection.path.split("/").pop() ?? selection.path;
      const path = selection.path;
      return { key: `file:${path}`, title, detail: path, render: () => <WorkspaceFileFocus path={path} /> };
    }
    case "diff": {
      const title = selection.path.split("/").pop() ?? selection.path;
      const path = selection.path;
      return { key: `diff:${path}`, title, detail: path, render: () => <DiffFocus path={path} /> };
    }
    case "view": {
      const id = selection.id;
      const view = getView(id);
      if (!view) return { key: `missing:${id}`, title: "View", render: () => <MissingView id={id} /> };
      const Component = view.Component;
      return { key: `view:${view.id}`, title: view.title, render: () => <Component /> };
    }
  }
}

export function useResolvedFocus(): ResolvedFocus {
  const describedFocus = described(useApp().selection);
  return {
    key: describedFocus.key,
    title: describedFocus.title,
    detail: describedFocus.detail,
    body: describedFocus.render(),
  };
}

export function useFocusTitle(): { title: string; detail?: string } {
  const describedFocus = described(useApp().selection);
  return { title: describedFocus.title, detail: describedFocus.detail };
}
