import { useRef, type PointerEvent } from "react";

/** Pixels a handle must be dragged down before a bottom sheet closes. */
const DRAG_CLOSE_PX = 48;

/**
 * Pointer handlers for a bottom sheet's handle: drag it down past DRAG_CLOSE_PX to close. A tap is the button's own click.
 * The sheet renders the handle only on a phone; on a wide screen nothing needs it.
 */
export function useSheetDrag(onClose: () => void) {
  const startY = useRef<number | undefined>(undefined);
  return {
    onPointerDown: (event: PointerEvent) => {
      startY.current = event.clientY;
    },
    onPointerUp: (event: PointerEvent) => {
      if (startY.current !== undefined && event.clientY - startY.current > DRAG_CLOSE_PX) onClose();
      startY.current = undefined;
    },
    onPointerCancel: () => {
      startY.current = undefined;
    },
  };
}
