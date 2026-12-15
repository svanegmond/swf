import { useEffect, useSyncExternalStore } from "react";
import type { Collection as Declared, GetResult } from "../../../shared/collections.ts";
import { store } from "../store.ts";
import { cardUnseen, type CardSeen } from "./card-seen.ts";
import { detailKey, type FeedState, type Loaded } from "./feed.ts";

export function useCollectionsFeed(): FeedState {
  return useSyncExternalStore(store.collections.subscribe, store.collections.getSnapshot, store.collections.getSnapshot);
}

/** A collection's declaration, once the registry has loaded. */
export function declaredIn(feed: FeedState, id: string): Declared | undefined {
  return feed.registry?.find((each) => each.id === id);
}

/** Something in the collection's last list is unseen: its strip icon's dot. */
export function listUnread(feed: FeedState, id: string, seen: CardSeen): boolean {
  return feed.lists[id]?.value?.cards.some((card) => cardUnseen(seen, id, card)) ?? false;
}

/** The item's detail, kept fresh while the caller is mounted. */
export function useDetail(id: string, item: string): Loaded<GetResult> | undefined {
  const feed = useCollectionsFeed();
  useEffect(() => store.collections.watchDetail(id, item), [id, item]);
  return feed.details[detailKey(id, item)];
}

/** When an item changed, from its last read (its `updatedAt`), in ms. */
export function itemUpdatedAt(feed: FeedState, id: string, item: string): number | undefined {
  const at = feed.details[detailKey(id, item)]?.value?.updatedAt;
  return at === undefined ? undefined : Date.parse(at);
}

/** The Detail's breadcrumb for a collection: "Bench › run-3", the item's title once it has loaded. */
export function collectionCrumb(feed: FeedState, id: string, item: string | undefined): string {
  const title = declaredIn(feed, id)?.title ?? id;
  if (item === undefined) return title;
  return `${title} › ${feed.details[detailKey(id, item)]?.value?.header?.title ?? item}`;
}
