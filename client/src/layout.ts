import { useSyncExternalStore } from "react";

/** Below this width the shell shows one panel at a time. Desktop multi-panel layout is unchanged. */
export const NARROW_MAX_WIDTH = 720;

type Media = {
  matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
};

function mediaQuery(): Media | undefined {
  const matchMedia = (globalThis as { matchMedia?: (query: string) => Media }).matchMedia;
  return matchMedia?.(`(max-width: ${NARROW_MAX_WIDTH}px)`);
}

function subscribeNarrow(listener: () => void): () => void {
  const media = mediaQuery();
  if (!media) return () => {};
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

function narrowSnapshot(): boolean {
  return mediaQuery()?.matches === true;
}

/** True when the viewport is phone-narrow. Server/test render without matchMedia reads false. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, narrowSnapshot, () => false);
}

export type NarrowPanel = "lists" | "focus" | "agent";
