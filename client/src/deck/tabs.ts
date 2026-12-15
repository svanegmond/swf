/** The Deck's tabs, in order: the Board is pinned first, then the tools. */
export const DECK_TABS = [
  { id: "board", label: "Board" },
  { id: "cron", label: "Cron" },
  { id: "bv", label: "BV" },
  { id: "terminal", label: "Terminal" },
] as const;
export type DeckTabId = (typeof DECK_TABS)[number]["id"];

export function isDeckTab(value: unknown): value is DeckTabId {
  return DECK_TABS.some((tab) => tab.id === value);
}
