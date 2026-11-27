import { useSyncExternalStore } from "react";

/**
 * Why Browse models… is open, which decides each row's actions:
 * - `active`: Use now (the chat config) and Save to preset….
 * - `preset`: Use for <slug>, pointing that preset at the model.
 * - `new-preset`: Make preset…, naming a new preset on the model.
 * - `field`: Use, handing the ref to `onPick` (harness extension model fields).
 */
export type BrowseTarget =
  | { kind: "active" }
  | { kind: "preset"; slug: string }
  | { kind: "new-preset" }
  | { kind: "field"; label: string; onPick: (ref: string) => void };

let target: BrowseTarget | null = null;
const listeners = new Set<() => void>();

function set(next: BrowseTarget | null): void {
  target = next;
  for (const listener of listeners) listener();
}

export const openBrowse = (next: BrowseTarget): void => set(next);
export const closeBrowse = (): void => set(null);

export function useBrowseTarget(): BrowseTarget | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => target,
    () => target,
  );
}
