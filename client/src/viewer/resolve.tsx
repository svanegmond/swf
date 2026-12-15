import type { ReactNode } from "react";
import { CollectionDetail } from "../collections/CollectionDetail.tsx";
import { useApp } from "../store.ts";
import { selectionKey, type ViewerSelection } from "./model.ts";
import { getView } from "./view-registry.ts";
import { DiffFocus } from "./DiffFocus.tsx";
import { WorkspaceFileFocus } from "./WorkspaceFileFocus.tsx";

function EmptyViewer() {
  return (
    <div className="focus-inner">
      <div className="empty">
        <strong>Nothing open</strong>
        Pick something in the Navigator.
      </div>
    </div>
  );
}

function body(selection: ViewerSelection): ReactNode {
  switch (selection.kind) {
    case "none":
      return <EmptyViewer />;
    case "file":
      return <WorkspaceFileFocus path={selection.path} />;
    case "diff":
      return <DiffFocus path={selection.path} />;
    case "collection":
      return <CollectionDetail id={selection.id} item={selection.item} />;
    case "view": {
      // a view no longer registered (say, one persisted before it moved to the Deck) shows as nothing open
      const view = getView(selection.id);
      if (!view) return <EmptyViewer />;
      const Component = view.Component;
      return <Component />;
    }
  }
}

/** The shown document's body, keyed so a new document mounts fresh. */
export function useViewerBody(): { key: string; body: ReactNode } {
  const { selection } = useApp();
  return { key: selectionKey(selection), body: body(selection) };
}
