import type { Collection as Declared, ListResult } from "../../../shared/collections.ts";
import { selectedAgentHandle, store } from "../store.ts";
import { uiState } from "../uistate.ts";
import type { FeedState } from "./feed.ts";

/** A collection an agent owns, glanced at under its Crew card: the collection's name and one line of its last list. */
type CrewRow = { id: string; title: string; line: string };

/** Every collection the agent owns, in registry order (the first is its primary), each with the first line of its last list. */
function ownedRows(feed: FeedState, handle: string): CrewRow[] {
  return (feed.registry ?? [])
    .filter((declared: Declared) => declared.owner === handle)
    .map((declared) => {
      const list: ListResult | undefined = feed.lists[declared.id]?.value;
      const pills = list?.header?.pills?.map((pill) => pill.label).join(" · ");
      const first = list?.cards[0];
      const line = pills || (first ? (first.summary ? `${first.title} · ${first.summary}` : first.title) : "");
      return { id: declared.id, title: declared.title, line };
    });
}

/** The collection the Navigator shows for an agent: the one it last had open if it still owns it, else its primary. */
function homeOf(owned: readonly { id: string }[], remembered: string | undefined): string | undefined {
  return (owned.find((row) => row.id === remembered) ?? owned[0])?.id;
}

/**
 * Select an agent: Talk shows it, and the Navigator moves to `collection` or, when none is named, to its home. An agent
 * that owns no collection leaves the Navigator alone. Returns the collection the Navigator now shows, if it moved.
 */
export function switchAgent(handle: string, collection?: string): string | undefined {
  const feed = store.collections.getSnapshot();
  const leaving = selectedAgentHandle(store.state);
  const here = uiState.get().collection;
  if (leaving !== undefined && here !== undefined && ownedRows(feed, leaving).some((row) => row.id === here)) uiState.rememberAgentCollection(leaving, here);
  store.selectAgent(handle);
  const target = collection ?? homeOf(ownedRows(feed, handle), uiState.get().agentCollections[handle]);
  if (target === undefined) return undefined;
  uiState.setCollection(target);
  return target;
}
