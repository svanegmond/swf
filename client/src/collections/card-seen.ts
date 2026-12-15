import type { ListResult } from "../../../shared/collections.ts";

export type ListCard = ListResult["cards"][number];

/** Per collection id, per card id: what the card said when this browser last saw it. A collection with no entry has not been met yet. */
export type CardSeen = Record<string, Record<string, string>>;

/** What a card shows: when any of this changes, the card has news. */
const signature = (card: ListCard): string => JSON.stringify([card.title, card.status, card.summary, card.fields]);

/**
 * Bring the marks in line with the lists just loaded. A collection met for the first time counts as seen, so a
 * module installed or a browser opened fresh shows no dots; after that a card that is new or changed is unseen.
 * A card that left its list drops its mark. Returns the same object when nothing changed.
 */
export function syncCardSeen(seen: CardSeen, lists: Readonly<Record<string, { readonly value?: ListResult }>>): CardSeen {
  let next = seen;
  for (const [id, loaded] of Object.entries(lists)) {
    if (!loaded.value) continue;
    const ids = new Set(loaded.value.cards.map((card) => card.id));
    const known = seen[id];
    const marks = Object.fromEntries(known === undefined ? loaded.value.cards.map((card) => [card.id, signature(card)]) : Object.entries(known).filter(([card]) => ids.has(card)));
    if (known === undefined || Object.keys(marks).length !== Object.keys(known).length) next = { ...next, [id]: marks };
  }
  return next;
}

/** The card is new or changed since this browser saw it, or its module flagged it. */
export function cardUnseen(seen: CardSeen, id: string, card: ListCard): boolean {
  if (card.unread === true) return true;
  const marks = seen[id];
  return marks !== undefined && marks[card.id] !== signature(card);
}

/** `card` as just seen. Returns the same object when it already was. */
export function markCardSeen(seen: CardSeen, id: string, card: ListCard): CardSeen {
  if (seen[id]?.[card.id] === signature(card)) return seen;
  return { ...seen, [id]: { ...seen[id], [card.id]: signature(card) } };
}
