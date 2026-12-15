import { useLayoutEffect, type RefObject } from "react";

/** The tallest a growing field gets: half its panel, never less than two lines of room. */
function fieldCap(panelHeight: number): number {
  return Math.max(88, Math.floor(panelHeight / 2));
}

/**
 * Size a textarea to its content: resting at its CSS min-height, growing a line at a time up to
 * `fieldCap` of the enclosing panel, then scrolling inside. The panel is a column, so the box grows
 * upward while its bottom edge stays put. Refits when `value` changes and when the width changes
 * (wrapping moves); a height change alone does not refit, so there is no feedback loop.
 */
export function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      const cap = fieldCap(el.closest(".panel")?.clientHeight ?? window.innerHeight);
      el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
      el.style.overflowY = el.scrollHeight > cap ? "auto" : "hidden";
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, value]);
}
