import { autoUpdate, flip, offset, shift, size, useFloating, type Placement as FloatingPlacement } from "@floating-ui/react-dom";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Placement = "above" | "below" | "right" | "below-end";

const PLACEMENTS = { above: "top-start", below: "bottom-start", right: "right-start", "below-end": "bottom-end" } as const satisfies Record<Placement, FloatingPlacement>;
const GAP = 4;
const MARGIN = 8;

/** Open layers, innermost last. Esc and outside clicks act on the innermost only. */
const stack: symbol[] = [];

/**
 * Register an open layer. Esc closes the innermost layer without reaching the app's own Esc handling (which would
 * close Settings or stop the run). With `anchor`, a mousedown outside every layer and the anchor closes it too.
 */
export function useLayer(onClose: () => void, { anchor }: { anchor?: HTMLElement | null } = {}): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const id = Symbol("layer");
    stack.push(id);
    const top = () => stack[stack.length - 1] === id;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !top()) return;
      event.stopPropagation();
      event.preventDefault();
      close.current();
    };
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchor === undefined || !top() || anchor?.contains(target) || (target instanceof Element && target.closest("[data-floating]"))) return;
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      stack.splice(stack.indexOf(id), 1);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [anchor]);
}
/**
 * A layer attached to `anchor`: menus, flyouts, small panels. Rendered in a portal so it never reflows the page;
 * Floating UI keeps it on the anchor (flipping and shifting at the viewport edge, following scroll and resize).
 * Closes on Esc (without reaching the app's Esc handler) and on a click outside every open layer and the anchor.
 */
export function Floating({ anchor, placement, onClose, children, className = "", label }: { anchor: HTMLElement | null; placement: Placement; onClose: () => void; children: ReactNode; className?: string; label?: string }) {
  const { refs, floatingStyles, isPositioned } = useFloating({
    elements: { reference: anchor },
    placement: PLACEMENTS[placement],
    strategy: "fixed",
    // A flyout's first item lines up with the item that opened it, past the menu's own padding.
    // On a narrow screen a flyout fits neither beside its menu, so it may drop above or below it instead.
    middleware: [
      offset({ mainAxis: GAP, alignmentAxis: placement === "right" ? -GAP : 0 }),
      flip({ padding: MARGIN, ...(placement === "right" ? { fallbackPlacements: ["left-start", "top-end", "bottom-end"] } : {}) }),
      shift({ padding: MARGIN }),
      size({
        padding: MARGIN,
        apply({ availableWidth, availableHeight, elements }) {
          elements.floating.style.setProperty("--floating-max-w", `${Math.max(180, availableWidth)}px`);
          elements.floating.style.setProperty("--floating-max-h", `${Math.max(120, availableHeight)}px`);
        },
      }),
    ],
    whileElementsMounted: autoUpdate,
  });
  useLayer(onClose, { anchor });

  return createPortal(
    <div
      ref={refs.setFloating}
      data-floating
      role="dialog"
      aria-label={label}
      className={`floating ${className}`}
      style={{ ...floatingStyles, visibility: isPositioned ? undefined : "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}

/**
 * A keyboard-driven list of menu items (`role=menuitem*` descendants): arrows and Home/End move focus, and the checked
 * item (else the first) takes focus on open. `onBack` runs on ArrowLeft, for closing a flyout.
 */
export function MenuList({ children, label, onBack }: { children: ReactNode; label: string; onBack?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
  useEffect(() => {
    // The layer is hidden until Floating UI has placed it, and a hidden item cannot take focus: try again next frame.
    let frames = 0;
    let handle = 0;
    const focusFirst = () => {
      const all = items();
      const target = all.find((item) => item.getAttribute("aria-checked") === "true") ?? all[0];
      target?.focus();
      if (target && document.activeElement !== target && frames++ < 10) handle = requestAnimationFrame(focusFirst);
    };
    focusFirst();
    return () => cancelAnimationFrame(handle);
  }, []);
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className="menu"
      onKeyDown={(event) => {
        const all = items();
        const at = all.indexOf(document.activeElement as HTMLElement);
        const go = (index: number) => {
          event.preventDefault();
          all[(index + all.length) % all.length]?.focus();
        };
        if (event.key === "ArrowDown") go(at + 1);
        else if (event.key === "ArrowUp") go(at - 1);
        else if (event.key === "Home") go(0);
        else if (event.key === "End") go(all.length - 1);
        else if (event.key === "ArrowLeft" && onBack) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      {children}
    </div>
  );
}

const TIP_DELAY_MS = 350;
const TIP_OFFSET = 14;

/**
 * A tooltip that follows the pointer while it is over the target, after a short delay. Spread `handlers` on the
 * target and render `tip`. Pass `enabled: false` while a menu from the same target is open.
 */
export function usePointerTip(content: () => ReactNode, enabled = true): { handlers: Record<string, (event: React.PointerEvent) => void>; tip: ReactNode } {
  const [shown, setShown] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const pointer = useRef({ x: 0, y: 0 });
  const { refs, floatingStyles, update } = useFloating({
    placement: "top-start",
    strategy: "fixed",
    middleware: [offset({ mainAxis: TIP_OFFSET, alignmentAxis: TIP_OFFSET }), flip({ padding: MARGIN, fallbackPlacements: ["bottom-start", "top-end", "bottom-end"] }), shift({ padding: MARGIN })],
  });
  useEffect(() => {
    // A zero-size reference at the pointer; moving the pointer re-runs placement against it.
    refs.setReference({ getBoundingClientRect: () => DOMRect.fromRect({ ...pointer.current, width: 0, height: 0 }) });
  }, [refs]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const track = (event: React.PointerEvent) => {
    pointer.current = { x: event.clientX, y: event.clientY };
    update();
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setShown(false);
  };
  const handlers = {
    onPointerEnter: (event: React.PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      track(event);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setShown(true), TIP_DELAY_MS);
    },
    onPointerMove: (event: React.PointerEvent) => {
      if (event.pointerType === "mouse") track(event);
    },
    onPointerLeave: hide,
    onPointerDown: hide,
  };
  let tip: ReactNode = null;
  if (enabled && shown) {
    tip = createPortal(
      <div ref={refs.setFloating} className="pointer-tip" role="tooltip" style={floatingStyles}>
        {content()}
      </div>,
      document.body,
    );
  }
  return { handlers, tip };
}
