export type TabBadge =
  | { readonly kind: "clear" }
  | { readonly kind: "busy"; readonly count: number }
  | { readonly kind: "attention"; readonly count: number };

export type BadgeLatch = {
  readonly runningIds: readonly number[];
  readonly unseenFinishedIds: readonly number[];
};

export type BadgeSample = {
  readonly runningIds: readonly number[];
  readonly hidden: boolean;
};

export const EMPTY_BADGE_LATCH: BadgeLatch = { runningIds: [], unseenFinishedIds: [] };

const BUSY_FILL = "#2563eb";
const ATTENTION_FILL = "#d97706";
const BADGE_PREFIX = /^(?:●|!) \d+ /;

function uniqueSorted(ids: readonly number[]): readonly number[] {
  return [...new Set(ids)].sort((left, right) => left - right);
}

export function stepBadge(latch: BadgeLatch, sample: BadgeSample): { readonly latch: BadgeLatch; readonly badge: TabBadge } {
  const runningIds = uniqueSorted(sample.runningIds);
  const still = new Set(runningIds);
  const finished = latch.runningIds.filter((id) => !still.has(id));
  let unseenFinishedIds: readonly number[] = latch.unseenFinishedIds.filter((id) => !still.has(id));
  if (sample.hidden) unseenFinishedIds = uniqueSorted([...unseenFinishedIds, ...finished]);
  if (!sample.hidden && runningIds.length === 0) unseenFinishedIds = [];
  const next: BadgeLatch = { runningIds, unseenFinishedIds };
  if (runningIds.length > 0) return { latch: next, badge: { kind: "busy", count: runningIds.length } };
  if (unseenFinishedIds.length > 0) return { latch: next, badge: { kind: "attention", count: unseenFinishedIds.length } };
  return { latch: next, badge: { kind: "clear" } };
}

function baseTitleFrom(currentTitle: string): string {
  return currentTitle.replace(BADGE_PREFIX, "");
}

function faviconHref(fill: string, count: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${fill}"/><text x="16" y="22" text-anchor="middle" font-family="ui-sans-serif,sans-serif" font-size="16" font-weight="700" fill="#fff">${count}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function chromeFor(currentTitle: string, badge: TabBadge): { readonly title: string; readonly faviconHref: string | undefined } {
  const baseTitle = baseTitleFrom(currentTitle);
  switch (badge.kind) {
    case "clear":
      return { title: baseTitle, faviconHref: undefined };
    case "busy":
      return { title: `● ${badge.count} ${baseTitle}`, faviconHref: faviconHref(BUSY_FILL, badge.count) };
    case "attention":
      return { title: `! ${badge.count} ${baseTitle}`, faviconHref: faviconHref(ATTENTION_FILL, badge.count) };
  }
}
