import { useEffect, useState, type KeyboardEvent, type RefObject } from "react";

/** The control Tab or Shift+Tab must wrap to so focus stays in the dialog; undefined leaves the browser's own move. */
export function trapTarget<T>(controls: readonly T[], active: T | null, shift: boolean): T | undefined {
  if (shift) return active === controls[0] || active === null || !controls.includes(active) ? controls.at(-1) : undefined;
  return active === controls.at(-1) ? controls[0] : undefined;
}

/** Keydown handler for a dialog: Tab and Shift+Tab wrap inside the element it is attached to. */
export function keepFocusInside(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "Tab") return;
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled)"))
    .filter((node) => node.getClientRects().length > 0);
  const target = trapTarget(controls, document.activeElement as HTMLElement | null, event.shiftKey);
  if (!target) return;
  event.preventDefault();
  target.focus();
}

/** Focuses the dialog on mount and returns focus to the element focused before the dialog rendered, on unmount. */
export function useRestoreFocus(dialog: RefObject<HTMLElement | null>): void {
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    dialog.current?.focus();
    return () => opener?.focus();
  }, []);
}
