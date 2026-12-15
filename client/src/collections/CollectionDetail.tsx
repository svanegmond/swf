import type { GetResult } from "../../../shared/collections.ts";
import { useNarrow } from "../layout.ts";
import { useSheetDrag } from "../sheet.ts";
import { store } from "../store.ts";
import { Icon } from "../ui.tsx";
import { ActionBar } from "./ActionBar.tsx";
import { BlocksView } from "./Blocks.tsx";
import { Dialog } from "./Dialog.tsx";
import { declaredIn, useCollectionsFeed, useDetail } from "./use-feed.ts";

/** An item's header (title, pills, actions) and its blocks: the body of the Detail and of the row popover. */
function ItemBody({ id, item }: { id: string; item: string }) {
  const loaded = useDetail(id, item);
  if (loaded === undefined) return <div className="empty" data-collection-state="loading">Loading…</div>;
  const result: GetResult | undefined = loaded.value;
  return (
    <>
      {loaded.error !== undefined && (
        <div className="err" role="alert" data-collection-error>
          {loaded.error}
          <button type="button" className="btn sm" onClick={() => void store.collections.readDetail(id, item)}>Retry</button>
        </div>
      )}
      {result && (
        <>
          <div className="coll-head row" data-collection-head>
            <h2 className="coll-title">{result.header?.title ?? item}</h2>
            {result.header?.pills?.map((pill) => (
              <span key={pill.label} className="chip" data-tone={pill.tone}>{pill.label}</span>
            ))}
            <span className="spacer" />
            <ActionBar id={id} item={item} actions={result.header?.actions ?? []} />
          </div>
          <BlocksView collection={id} item={item} blocks={result.blocks} />
        </>
      )}
    </>
  );
}

/** The Detail for a collection selection: the item, or a prompt to pick one. */
export function CollectionDetail({ id, item }: { id: string; item: string | undefined }) {
  const feed = useCollectionsFeed();
  const declared = declaredIn(feed, id);
  if (feed.registry !== undefined && declared === undefined) {
    return (
      <div className="focus-inner">
        <div className="empty" data-collection-state="unknown">
          <strong>No collection "{id}"</strong>
          It is not declared by any module.
        </div>
      </div>
    );
  }
  if (item === undefined) {
    return (
      <div className="focus-inner">
        <div className="empty" data-collection-state="no-item">
          <strong>{declared?.title ?? id}</strong>
          Pick an item in the Navigator.
        </div>
      </div>
    );
  }
  return (
    <div className="focus-inner" data-collection={id} data-item={item}>
      <ItemBody id={id} item={item} />
    </div>
  );
}

/** A glance at an item: a modal over the page. "open in detail" promotes it into the Detail and its history. */
export function CollectionPopover() {
  const { popover } = useCollectionsFeed();
  const narrow = useNarrow();
  const close = () => store.collections.closePopover();
  const sheetDrag = useSheetDrag(close);
  if (!popover) return null;
  return (
    <Dialog label="Item" onClose={close} className={`coll-popover${narrow ? " sheet" : ""}`}>
      {narrow && <button type="button" className="sheet-handle" data-sheet-handle aria-label="Close (drag down or tap)" onClick={close} {...sheetDrag} />}
      <div className="coll-popover-bar row">
        <span className="spacer" />
        <button
          type="button"
          className="btn sm ghost"
          data-action="open-in-detail"
          onClick={() => {
            store.open({ kind: "collection", id: popover.id, item: popover.item });
            close();
          }}
        >
          open in detail ↗
        </button>
        <button type="button" className="btn sm ghost icon-btn" data-action="close-popover" aria-label="Close" title="Close" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      <div className="coll-popover-body" data-collection={popover.id} data-item={popover.item}>
        <ItemBody id={popover.id} item={popover.item} />
      </div>
    </Dialog>
  );
}
