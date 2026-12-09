"use client";

import { useEffect, useEffectEvent, type RefObject } from "react";
import {
  getWheelZoomScaleFactor,
  isLikelyTrackpadGesture,
} from "~/components/mermaid-diagram-helpers";

// One ⌘/Ctrl + wheel notch zooms by a fifth.
const MOUSE_NOTCH_ZOOM = Math.log(1.2);

type SafariGestureEvent = Event & {
  scale: number;
  clientX: number;
  clientY: number;
};

/**
 * Wheel and trackpad input over the viewer. In the page (`scrollsPage`), a
 * plain wheel keeps scrolling the page and only a pinch (ctrl/⌘ + wheel, or
 * Safari's gesture events) zooms; `onPlainWheel` hears the scroll it let
 * through. Full screen, a trackpad pans and a mouse wheel zooms.
 */
export function useDiagramWheelGestures({
  enabled,
  layerRef,
  onStart,
  hasActivePointers,
  panBy,
  zoomAroundPoint,
  scrollsPage = false,
  onPlainWheel,
}: {
  enabled: boolean;
  layerRef: RefObject<HTMLDivElement | null>;
  onStart: () => void;
  hasActivePointers: () => boolean;
  panBy: (x: number, y: number) => void;
  zoomAroundPoint: (factor: number, x: number, y: number) => void;
  scrollsPage?: boolean;
  onPlainWheel?: () => void;
}) {
  const handlePan = useEffectEvent(panBy);
  const handleZoom = useEffectEvent(zoomAroundPoint);
  const start = useEffectEvent(onStart);
  const isPointerGesture = useEffectEvent(hasActivePointers);
  const plainWheel = useEffectEvent(() => onPlainWheel?.());

  useEffect(() => {
    const layer = layerRef.current;
    if (!enabled || !layer) return;
    let wheelMode: "pan" | "zoom" | null = null;
    let lastWheelTime = -Infinity;
    let gestureScale: number | null = null;

    const onWheel = (event: WheelEvent) => {
      if (event.deltaX === 0 && event.deltaY === 0) return;
      if (scrollsPage && !event.ctrlKey && !event.metaKey) {
        if (gestureScale === null) plainWheel();
        return;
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
      if (!wheelMode || event.timeStamp - lastWheelTime > 180) {
        wheelMode = isLikelyTrackpadGesture(event) ? "pan" : "zoom";
      }
      lastWheelTime = event.timeStamp;
      if (wheelMode === "pan") handlePan(-event.deltaX, -event.deltaY);
      else
        handleZoom(
          getWheelZoomScaleFactor(event),
          event.clientX,
          event.clientY,
        );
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
    };
    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      reset();
    };
    layer.addEventListener("wheel", onWheel, { passive: false });
    layer.addEventListener("gesturestart", onGestureStart, { passive: false });
    layer.addEventListener("gesturechange", onGestureChange, {
      passive: false,
    });
    layer.addEventListener("gestureend", onGestureEnd, { passive: false });
    window.addEventListener("blur", reset);
    return () => {
      layer.removeEventListener("wheel", onWheel);
      layer.removeEventListener("gesturestart", onGestureStart);
      layer.removeEventListener("gesturechange", onGestureChange);
      layer.removeEventListener("gestureend", onGestureEnd);
      window.removeEventListener("blur", reset);
    };
  }, [enabled, layerRef, scrollsPage]);
}
