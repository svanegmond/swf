import { useEffect } from "react";
import { useCollectionsFeed } from "../collections/use-feed.ts";
import { activeCollection, navigatorCollections } from "../navigator/collections.tsx";
import { useApp } from "../store.ts";
import { useTeam } from "../team.ts";
import { TeamRail } from "./TeamRail.tsx";
import { CollectionIcon } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";

/** The left column: a strip of collection icons and the selected collection's header and list. */
export function NavigatorPanel() {
  const app = useApp();
  const ui = useUi();
  const feed = useCollectionsFeed();
  const collections = navigatorCollections(feed.registry);
  const { agents } = useTeam();
  const current = activeCollection(collections, ui.collection);
  // a link or a reload that opens an agent's item shows that collection in the strip
  const shownId = app.selection.kind === "collection" ? app.selection.id : undefined;
  useEffect(() => {
    if (shownId !== undefined && collections.some((collection) => collection.id === shownId) && ui.collection !== shownId) uiState.setCollection(shownId);
  }, [shownId, collections.length]);
  const move = (event: React.KeyboardEvent<HTMLElement>) => {
    const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const icons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-collection]")];
    const at = icons.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? icons.length - 1 : (at + (event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1) + icons.length) % icons.length;
    icons[next]?.focus();
  };
  return (
    <section className="panel lists" data-panel="lists">
      <nav className="nav-strip" role="toolbar" aria-label="Collections" aria-orientation="vertical" onKeyDown={move}>
        <TeamRail />
        <span className="rail-spacer" />
        {collections.map((collection) => (
          <button
            key={collection.id}
            type="button"
            className="nav-icon"
            data-collection={collection.id}
            data-owner={collection.owner}
            style={{ ["--agent" as string]: agents.find((agent) => agent.handle === collection.owner)?.accent }}
            data-selected={collection.id === current.id || undefined}
            data-unread={collection.unread(app, feed) || undefined}
            aria-pressed={collection.id === current.id}
            title={collection.title}
            aria-label={collection.title}
            tabIndex={collection.id === current.id ? 0 : -1}
            onClick={() => uiState.setCollection(collection.id)}
          >
            <CollectionIcon name={collection.icon} size={18} />
          </button>
        ))}
      </nav>
      <div className="nav-pane" data-collection-pane={current.id} style={{ width: ui.widths.lists }}>
        <current.Header id={current.id} />
        <current.List id={current.id} />
      </div>
    </section>
  );
}
