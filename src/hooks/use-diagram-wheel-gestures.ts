"use client";

import { useEffect, useEffectEvent, type RefObject } from "react";
import {
  getWheelZoomScaleFactor,
  isLikelyTrackpadGesture,
} from "~/components/mermaid-diagram-helpers";

// One ⌘/Ctrl + wheel notch zooms by a fifth.
const MOUSE_NOTCH_ZOOM = Math.log(1.2);
// In the page: a pause this long ends one wheel gesture (a flick of the
// wheel, a two-finger swipe and its momentum). Each gesture goes wholly to
// the diagram or wholly to the page, decided by its first event.
const GESTURE_GAP_MS = 220;
// The pointer has to move this far over the diagram, and not while the page
// is still being scrolled, before the wheel is the diagram's: a pointer
// resting where the page scrolled the diagram under it is still reading
// the page.
const INTENT_PX = 4;
const SETTLE_MS = 250;

type SafariGestureEvent = Event & {
  scale: number;
  clientX: number;
  clientY: number;
};

/**
 * Wheel and trackpad input over the viewer: a mouse wheel zooms around the
 * pointer, a trackpad's two-finger scroll pans, a pinch (ctrl/⌘ + wheel, or
 * Safari's gesture events) zooms.
 *
 * In the page (`scrollsPage`) the page has to stay easy to scroll past a
 * diagram as wide as it, so the wheel is the diagram's only once the reader
 * means it: after the pointer has moved over the diagram (not merely had
 * the page scrolled under it) or pressed it. And a gesture with nowhere to
 * go in the diagram goes to the page: a wheel zooming out with the whole
 * diagram in view (`zoomRoom`: it zooms out no further than that, and the
 * next turn scrolls the page on), a two-finger scroll it cannot pan
 * (`canPan`). A pinch always zooms.
 */
export function useDiagramWheelGestures({
  enabled,
  layerRef,
  onStart,
  hasActivePointers,
  panBy,
  zoomAroundPoint,
  scrollsPage = false,
  zoomRoom,
  canPan,
}: {
  enabled: boolean;
  layerRef: RefObject<HTMLDivElement | null>;
  onStart: () => void;
  hasActivePointers: () => boolean;
  panBy: (x: number, y: number) => void;
  zoomAroundPoint: (factor: number, x: number, y: number) => void;
  scrollsPage?: boolean;
  /** How far it can zoom out before the whole diagram is in view (the
   *  factor to get there: 1 when it is). */
  zoomRoom?: () => number;
  /** Whether a pan by (x, y) would move the view at all. */
  canPan?: (x: number, y: number) => boolean;
}) {
  const handlePan = useEffectEvent(panBy);
  const handleZoom = useEffectEvent(zoomAroundPoint);
  const start = useEffectEvent(onStart);
  const isPointerGesture = useEffectEvent(hasActivePointers);
  const roomOut = useEffectEvent(() => zoomRoom?.() ?? 0);
  const pannable = useEffectEvent((x: number, y: number) =>
    canPan ? canPan(x, y) : true,
  );

  useEffect(() => {
    const layer = layerRef.current;
    if (!enabled || !layer) return;
    let wheelMode: "pan" | "zoom" | null = null;
    let lastWheelTime = -Infinity;
    let gestureScale: number | null = null;
    // In the page: whether the reader has taken the wheel (see above), who
    // the gesture under way belongs to, and when the page last scrolled.
    let engaged = false;
    let owner: "page" | "diagram" = "page";
    let lastPageWheel = -Infinity;
    let moveFrom: { x: number; y: number } | null = null;

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || engaged) return;
      // Screen positions: they stay put when the page scrolls under them.
      const at = { x: event.screenX, y: event.screenY };
      if (event.timeStamp - lastPageWheel < SETTLE_MS || !moveFrom) {
        moveFrom = at;
        return;
      }
      if (Math.hypot(at.x - moveFrom.x, at.y - moveFrom.y) >= INTENT_PX)
        engaged = true;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse") engaged = true;
    };
    const onPointerLeave = () => {
      engaged = false;
      moveFrom = null;
    };

    const onWheel = (event: WheelEvent) => {
      if (event.deltaX === 0 && event.deltaY === 0) return;
      const pinch = event.ctrlKey || event.metaKey;
      if (scrollsPage && !pinch) {
        const fresh = event.timeStamp - lastWheelTime > GESTURE_GAP_MS;
        if (fresh) {
          wheelMode = isLikelyTrackpadGesture(event) ? "pan" : "zoom";
          owner =
            engaged &&
            gestureScale === null &&
            (wheelMode === "pan"
              ? pannable(-event.deltaX, -event.deltaY)
              : event.deltaY < 0 || roomOut() < 0.999)
              ? "diagram"
              : "page";
        }
        lastWheelTime = event.timeStamp;
        // A mouse wheel zoomed out to the whole diagram scrolls the page
        // on, mid-turn.
        if (
          owner === "diagram" &&
          wheelMode === "zoom" &&
          event.deltaY > 0 &&
          roomOut() >= 0.999
        )
          owner = "page";
        if (owner === "page") {
          // Scrolling the page: the wheel stays the page's until the
          // reader moves over the diagram again.
          lastPageWheel = event.timeStamp;
          engaged = false;
          moveFrom = null;
          return;
        }
      }
      event.preventDefault();
      if (gestureScale !== null) return;
      start();
      if (event.ctrlKey || event.metaKey) {
        // A pinch sends small deltas; a mouse wheel held with ⌘/Ctrl sends
        // whole notches, each a gentle step rather than a leap.
        const notch =
          event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
          (Number.isInteger(event.deltaY) && Math.abs(event.deltaY) >= 50);
        handleZoom(
          notch
            ? Math.exp(-Math.sign(event.deltaY) * MOUSE_NOTCH_ZOOM)
            : getWheelZoomScaleFactor(event),
          event.clientX,
          event.clientY,
        );
        return;
      }
      // Acceleration and momentum must not turn one scroll into two gestures.
      if (
        !scrollsPage &&
        (!wheelMode || event.timeStamp - lastWheelTime > 180)
      ) {
        wheelMode = isLikelyTrackpadGesture(event) ? "pan" : "zoom";
      }
      if (!scrollsPage) lastWheelTime = event.timeStamp;
      if (wheelMode === "pan") {
        handlePan(-event.deltaX, -event.deltaY);
        return;
      }
      let factor = getWheelZoomScaleFactor(event);
      // In the page it zooms out to the whole diagram and no further.
      if (scrollsPage && factor < 1) factor = Math.max(factor, roomOut());
      handleZoom(factor, event.clientX, event.clientY);
    };
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      if (isPointerGesture()) return;
      start();
      gestureScale = 1;
    };
    // Safari's gesture events always stop here: unhandled, iOS zooms the
    // whole page. Fingers on a touch screen pinch through pointer events
    // (use-diagram-pointer-gestures); these only zoom for a trackpad.
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      if (gestureScale === null) return;
      if (isPointerGesture()) {
        gestureScale = null;
        return;
      }
      const gesture = event as SafariGestureEvent;
      if (!Number.isFinite(gesture.scale) || gesture.scale <= 0) return;
      const bounds = layer.getBoundingClientRect();
      handleZoom(
        gesture.scale / gestureScale,
        Number.isFinite(gesture.clientX)
          ? gesture.clientX
          : bounds.left + bounds.width / 2,
        Number.isFinite(gesture.clientY)
          ? gesture.clientY
          : bounds.top + bounds.height / 2,
      );
      gestureScale = gesture.scale;
    };
    const reset = () => {
      gestureScale = null;
      wheelMode = null;
      lastWheelTime = -Infinity;
      engaged = false;
      moveFrom = null;
    };
    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      reset();
    };
    layer.addEventListener("wheel", onWheel, { passive: false });
    if (scrollsPage) {
      layer.addEventListener("pointermove", onPointerMove, { passive: true });
      layer.addEventListener("pointerdown", onPointerDown, { passive: true });
      layer.addEventListener("pointerleave", onPointerLeave);
    }
    layer.addEventListener("gesturestart", onGestureStart, { passive: false });
    layer.addEventListener("gesturechange", onGestureChange, {
      passive: false,
    });
    layer.addEventListener("gestureend", onGestureEnd, { passive: false });
    window.addEventListener("blur", reset);
    return () => {
      layer.removeEventListener("wheel", onWheel);
      layer.removeEventListener("pointermove", onPointerMove);
      layer.removeEventListener("pointerdown", onPointerDown);
      layer.removeEventListener("pointerleave", onPointerLeave);
      layer.removeEventListener("gesturestart", onGestureStart);
      layer.removeEventListener("gesturechange", onGestureChange);
      layer.removeEventListener("gestureend", onGestureEnd);
      window.removeEventListener("blur", reset);
    };
  }, [enabled, layerRef, scrollsPage]);
}
