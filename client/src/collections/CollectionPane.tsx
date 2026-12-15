import { useApp, store } from "../store.ts";
import { isSelectedCollection } from "../viewer/model.ts";
import { ActionBar } from "./ActionBar.tsx";
import { cardUnseen } from "./card-seen.ts";
import { declaredIn, useCollectionsFeed } from "./use-feed.ts";

/** The pane header of an agent's collection: its title, the list's pills, and the actions it declares or the list offers. */
export function CollectionHeader({ id }: { id: string }) {
  const feed = useCollectionsFeed();
  const declared = declaredIn(feed, id);
  const header = feed.lists[id]?.value?.header;
  const actions = [...(declared?.actions ?? []), ...(header?.actions ?? [])];
  return (
    <div className="bar collection-header" data-bar="collection">
      <span className="bar-label">{header?.title ?? declared?.title ?? id}</span>
      {header?.pills?.map((pill) => (
        <span key={pill.label} className="chip" data-tone={pill.tone}>{pill.label}</span>
      ))}
      <span className="spacer" />
      <ActionBar id={id} actions={actions} />
    </div>
  );
}

/** The cards of an agent's collection. A card opens the item in the Detail, or as a popover when it asks for one. */
export function CollectionList({ id }: { id: string }) {
  const app = useApp();
  const feed = useCollectionsFeed();
  const loaded = feed.lists[id];
  if (loaded === undefined) return <div className="empty" data-collection-state="loading">Loading…</div>;
  const cards = loaded.value?.cards ?? [];
  return (
    <div className="list-body coll-cards" data-collection-list={id}>
      {loaded.error !== undefined && (
        <div className="err small" role="alert" data-collection-error>
          {loaded.error} <button type="button" className="btn sm" onClick={() => void store.collections.readList(id)}>Retry</button>
        </div>
      )}
      {loaded.value && cards.length === 0 && <div className="empty"><strong>Nothing here yet</strong></div>}
      {cards.map((card) => {
        const unseen = cardUnseen(app.cardSeen, id, card);
        return (
        <button
          key={card.id}
          type="button"
          className={`coll-card${isSelectedCollection(app.selection, id, card.id) ? " active" : ""}`}
          data-card={card.id}
          data-unread={unseen || undefined}
          onClick={() => {
            store.markCardSeen(id, card);
            if (card.open === "popover") store.collections.openPopover(id, card.id);
            else store.open({ kind: "collection", id, item: card.id });
          }}
        >
          <span className="coll-card-top">
            {unseen && <span className="dot" aria-label="unread" />}
            <span className="coll-card-title">{card.title}</span>
            {card.status && <span className="chip" data-tone={card.status.tone}>{card.status.label}</span>}
          </span>
          {card.summary !== undefined && <span className="dim small">{card.summary}</span>}
          {card.fields && card.fields.length > 0 && (
            <span className="coll-card-fields small">
              {card.fields.map((field) => (
                <span key={field.label}><span className="dim">{field.label}</span> {field.value}</span>
              ))}
            </span>
          )}
        </button>
        );
      })}
    </div>
  );
}
