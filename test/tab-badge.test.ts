import { describe, expect, it } from "vitest";
import {
  chromeFor,
  EMPTY_BADGE_LATCH,
  stepBadge,
  type BadgeLatch,
  type BadgeSample,
  type TabBadge,
} from "../client/src/tab-badge.ts";

const BASE = "Tiny Software Factory";

function play(samples: readonly BadgeSample[]): { readonly latch: BadgeLatch; readonly badge: TabBadge } {
  let latch = EMPTY_BADGE_LATCH;
  let badge: TabBadge = { kind: "clear" };
  for (const sample of samples) {
    const stepped = stepBadge(latch, sample);
    latch = stepped.latch;
    badge = stepped.badge;
  }
  return { latch, badge };
}

function iconText(href: string | undefined): string {
  if (href === undefined || !href.startsWith("data:image/svg+xml,")) throw new Error(`expected an svg icon, got ${String(href)}`);
  return decodeURIComponent(href.slice("data:image/svg+xml,".length));
}

describe("tab badge", () => {
  it("shows a busy count while any run is present", () => {
    const { badge } = play([
      { runningIds: [], hidden: true },
      { runningIds: [3], hidden: true },
      { runningIds: [3, 5], hidden: false },
    ]);
    expect(badge).toEqual({ kind: "busy", count: 2 });
    const chrome = chromeFor(BASE, badge);
    expect(chrome.title).toBe("● 2 Tiny Software Factory");
    expect(iconText(chrome.faviconHref)).toContain(">2<");
    expect(iconText(chrome.faviconHref)).toContain("#2563eb");
  });

  it("marks unseen finishes while the tab is hidden, then clears when it is visible and idle", () => {
    const hiddenFinish = play([
      { runningIds: [1, 4], hidden: true },
      { runningIds: [4], hidden: true },
      { runningIds: [], hidden: true },
    ]);
    expect(hiddenFinish.badge).toEqual({ kind: "attention", count: 2 });
    const stillHidden = stepBadge(hiddenFinish.latch, { runningIds: [], hidden: true });
    expect(stillHidden.badge).toEqual({ kind: "attention", count: 2 });
    expect(stillHidden.latch.unseenFinishedIds).toEqual([1, 4]);
    const attention = chromeFor(BASE, hiddenFinish.badge);
    expect(attention.title).toBe("! 2 Tiny Software Factory");
    expect(iconText(attention.faviconHref)).toContain(">2<");
    expect(iconText(attention.faviconHref)).toContain("#d97706");

    const acknowledged = stepBadge(hiddenFinish.latch, { runningIds: [], hidden: false });
    expect(acknowledged.badge).toEqual({ kind: "clear" });
    expect(chromeFor(attention.title, acknowledged.badge)).toEqual({ title: BASE, faviconHref: undefined });
  });

  it("does not ask for attention when the run ends while the tab is visible", () => {
    const { badge } = play([
      { runningIds: [1], hidden: false },
      { runningIds: [], hidden: false },
    ]);
    expect(badge).toEqual({ kind: "clear" });
    expect(chromeFor("● 1 Tiny Software Factory", badge)).toEqual({ title: BASE, faviconHref: undefined });
  });

  it("ignores a finish on a visible tab, and counts a later finish while hidden", () => {
    const visibleFinish = play([
      { runningIds: [1, 2], hidden: false },
      { runningIds: [2], hidden: false },
    ]);
    expect(visibleFinish.badge).toEqual({ kind: "busy", count: 1 });
    expect(visibleFinish.latch.unseenFinishedIds).toEqual([]);
    const hiddenFinish = stepBadge(visibleFinish.latch, { runningIds: [], hidden: true });
    expect(hiddenFinish.latch.unseenFinishedIds).toEqual([2]);
    expect(hiddenFinish.badge).toEqual({ kind: "attention", count: 1 });
  });

  it("repeats the same sample without counting the finish again", () => {
    const once = play([
      { runningIds: [1, 2], hidden: true },
      { runningIds: [2], hidden: true },
    ]);
    const twice = stepBadge(once.latch, { runningIds: [2], hidden: true });
    expect(twice.latch.unseenFinishedIds).toEqual([1]);
    expect(twice.badge).toEqual({ kind: "busy", count: 1 });
    const still = stepBadge(twice.latch, { runningIds: [2], hidden: true });
    expect(still).toEqual(twice);
  });

  it("drops attention for a conversation that starts running again", () => {
    const finished = play([
      { runningIds: [6], hidden: true },
      { runningIds: [], hidden: true },
    ]);
    expect(finished.badge).toEqual({ kind: "attention", count: 1 });
    const again = stepBadge(finished.latch, { runningIds: [6], hidden: true });
    expect(again.latch.unseenFinishedIds).toEqual([]);
    expect(again.badge).toEqual({ kind: "busy", count: 1 });
  });
});
