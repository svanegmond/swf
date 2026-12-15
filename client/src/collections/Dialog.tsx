import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLayer } from "../model/floating.tsx";
import { keepFocusInside, useRestoreFocus } from "../settings/focus-trap.ts";

/** A modal: Tab stays inside, Esc and a click outside close it, focus returns to where it was. */
export function Dialog({ label, onClose, children, className = "" }: { label: string; onClose: () => void; children: ReactNode; className?: string }) {
  const dialog = useRef<HTMLDivElement>(null);
  useRestoreFocus(dialog);
  useLayer(onClose);
  return createPortal(
    <div className="scrim" data-modal="collection" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialog} className={`coll-dialog ${className}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={keepFocusInside}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
