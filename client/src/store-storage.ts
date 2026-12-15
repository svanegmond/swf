/** What the store keeps in the browser between page loads: unread marks and the conversation shown. Every call tolerates missing or full storage; marks then last this page only. */
import type { CardSeen } from "./collections/card-seen.ts";
import type { ConversationId, EntryId } from "../../shared/branches.ts";

const SEEN_KEY = "swf.lastSeen";
const CONV_SEEN_KEY = "swf.convSeen";
const CARD_SEEN_KEY = "swf.cardSeen";
const ACTIVE_KEY = "swf.active";

type SeenMarks = {
  lastSeen: Record<string, number>;
  convSeen: Record<ConversationId, EntryId>;
  /** True when no conversation mark was ever saved, so conversations met on first load count as seen. */
  convBaselineUnmarked: boolean;
};

export function loadSeen(): SeenMarks {
  const marks: SeenMarks = { lastSeen: {}, convSeen: {}, convBaselineUnmarked: false };
  try {
    marks.lastSeen = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
  } catch {
    // no localStorage (tests): start empty
  }
  try {
    const convSeen = localStorage.getItem(CONV_SEEN_KEY);
    marks.convBaselineUnmarked = convSeen === null;
    marks.convSeen = JSON.parse(convSeen ?? "{}");
  } catch {
    // no localStorage (tests): start empty
  }
  return marks;
}

export function isFirstVisit(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === null;
  } catch {
    return false;
  }
}

export function saveLastSeen(lastSeen: Record<string, number>): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(lastSeen));
  } catch {
    // ignore
  }
}

export function saveConvSeen(convSeen: Record<ConversationId, EntryId>): void {
  try {
    localStorage.setItem(CONV_SEEN_KEY, JSON.stringify(convSeen));
  } catch {
    // storage disabled or full: the in-memory mark still lasts this page
  }
}

export function loadCardSeen(): CardSeen {
  try {
    return JSON.parse(localStorage.getItem(CARD_SEEN_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export function saveCardSeen(cardSeen: CardSeen): void {
  try {
    localStorage.setItem(CARD_SEEN_KEY, JSON.stringify(cardSeen));
  } catch {
    // storage disabled or full: the in-memory mark still lasts this page
  }
}

export function loadActive(): number | undefined {
  try {
    return Number(sessionStorage.getItem(ACTIVE_KEY)) || undefined;
  } catch {
    return undefined;
  }
}

export function saveActive(conv: number): void {
  try {
    sessionStorage.setItem(ACTIVE_KEY, String(conv));
  } catch {
    // storage disabled: a reload starts on Lead
  }
}
