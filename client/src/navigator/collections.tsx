import type { ComponentType } from "react";
import type { Collection as Declared } from "../../../shared/collections.ts";
import { CollectionHeader, CollectionList } from "../collections/CollectionPane.tsx";
import { listUnread } from "../collections/use-feed.ts";
import type { FeedState } from "../collections/feed.ts";
import { FilesHeader, FilesList } from "../panels/FilesCollection.tsx";
import type { AppState } from "../store.ts";
import { unreadCountInScope } from "./unread.ts";

/** One collection in the Navigator: an icon in the strip, a header and a list in the pane. */
type Collection = {
  id: string;
  title: string;
  /** An icon name from ui.tsx, else a single emoji. */
  icon: string;
  /** Both get the collection's id; Files ignores it. */
  Header: ComponentType<{ id: string }>;
  List: ComponentType<{ id: string }>;
  /** Something in the collection changed since you looked: a dot on the strip icon. */
  unread: (app: AppState, feed: FeedState) => boolean;
  /** The agent that owns it: its accent is a thin tick on the strip icon. */
  owner?: string;
};

/** Files is built in; every other collection comes from `collections_list` and is drawn by the one collection renderer. */
const FILES: Collection = {
  id: "files",
  title: "Files",
  icon: "folder",
  Header: FilesHeader,
  List: FilesList,
  unread: (app) => app.surfaceUnread || unreadCountInScope(app.lastSeen, app.fileMtimes, app.entries, "files", app.selection) > 0,
};

const declaredCollection = (declared: Declared): Collection => ({
  id: declared.id,
  title: declared.title,
  icon: declared.icon,
  Header: CollectionHeader,
  List: CollectionList,
  unread: (app, feed) => listUnread(feed, declared.id, app.cardSeen),
  owner: declared.owner,
});

/** Files first, then the declared collections in the registry's order. */
export function navigatorCollections(registry: readonly Declared[] | undefined): readonly Collection[] {
  return [FILES, ...(registry ?? []).filter((declared) => declared.id !== FILES.id).map(declaredCollection)];
}

/** The picked collection while it exists, else the first. */
export function activeCollection(collections: readonly Collection[], picked: string | undefined): Collection {
  return collections.find((collection) => collection.id === picked) ?? collections[0]!;
}
