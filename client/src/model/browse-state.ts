import { useSyncExternalStore } from "react";

/**
 * Why Browse models… is open, which decides each row's actions:
 * - `preset`: Use for <slug>, pointing that preset at the model.
 * - `new-preset`: Make preset…, naming a new preset on the model.
 */
export type BrowseTarget =
  | { kind: "preset"; slug: string }
  | { kind: "new-preset" };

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
