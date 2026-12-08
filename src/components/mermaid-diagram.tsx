"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import DOMPurify from "dompurify";
import mermaid from "mermaid";
import { useTheme } from "next-themes";

import { useTextMeasure } from "~/components/e6/carved-diagram";
import { ArrowUpRight, Expand, X } from "lucide-react";
import {
  CANVAS_PAD,
  CarvedCanvas,
  canvasSize,
  pickCarveScale,
} from "~/components/mermaid-diagram-carved";
import { MermaidDiagramToolbar } from "~/components/mermaid-diagram-toolbar";
import {
  createHiddenRenderTarget,
  getDeskOpening,
  withDomNodesSerializingSafely,
} from "~/components/mermaid-diagram-helpers";
import type { CarvedGeometry } from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { extractLayout } from "~/features/diagram/extract-layout";
import {
  buildMermaidConfig,
  MERMAID_SVG_SANITIZE_OPTIONS,
} from "~/features/diagram/mermaid-config";
import {
  enforceSafeMermaidLinks,
  sanitizeMermaidSourceForRender,
} from "~/features/diagram/mermaid-security";
import {
  useMermaidViewport,
  type ReadingCrop,
} from "~/hooks/use-mermaid-viewport";
import { frameFew, shownBox } from "~/features/home/frame";
import { useScrollLock } from "~/components/ui/scroll-lock";
import {
  BUNDLED_LAYOUT,
  bundledLength,
  carveForViewer,
} from "~/components/mermaid-diagram-layout";
import { DiagramOverview } from "~/components/mermaid-diagram-overview";
import { cn } from "~/lib/utils";

import styles from "./mermaid-diagram.module.css";

interface MermaidChartProps {
  chart: string;
  zoomingEnabled?: boolean;
  onRenderError?: (message: string) => void;
  onRenderComplete?: () => void;
  containerClassName?: string;
  diagramClassName?: string;
  backgroundColor?: string;
  fitToContainer?: boolean;
  /**
   * "carved" (the default): E6's raised keys and engraved channels, redrawn
   * from Mermaid's layout. "mermaid": Mermaid's own SVG.
   */
  look?: "carved" | "mermaid";
  /** Where the carved keys take their light from (the page's slab). */
  lampRef?: RefObject<HTMLElement | null>;
  /**
   * Opens the diagram full screen. Given, the page offers it: on a phone the
   * whole drawing is the key (a tap on a part opens the viewer on that
   * part, picked; a tap never opens a file you cannot read), and the
   * viewer's keys gain a full-screen key.
   */
  onExpand?: () => void;
  /** Shown full screen (with `zoomingEnabled`): pinch, pan and a Close key. */
  expanded?: boolean;
  onCollapse?: () => void;
  /** What the full-screen viewer is called ("owner/repo"). */
  title?: string;
}

const INTERACTIVE_FIT_PADDING = 24;
// The in-page viewer fills the window under the page's header and the
// repository's keys, with the sponsor line and the slab's foot still on the
// first screen (FRAME_CHROME: about 180px above the frame, 108 below; the
// keys stack under the name below 1080px). A diagram that opens whole and
// is shorter takes only its own height. Keep in step with .frame
// (mermaid-diagram.module.css).
const MIN_FRAME_HEIGHT = 360;
const MAX_FRAME_HEIGHT = 980;
const MIN_ROOM_HEIGHT = 400;
const FRAME_CHROME = 288;
const STACKED_KEYS = 56;
// The viewer's keys take this much room at its top (in the page) or its
// bottom (full screen), past the fit padding: a fit leaves it clear.
const TOP_KEYS = { top: 40, bottom: 0 };
const BOTTOM_KEYS = { top: 0, bottom: 44 };
const TOOLTIP_DELAY_MS = 120;
// Full screen on a phone: how long its one-line hint stays.
const TOUCH_HINT_MS = 5000;
// Said once a visit: the hint full screen on a phone.
let touchHintSaid = false;
const WHEEL_HINT_MS = 1400;
const WHEEL_HINT_REST_MS = 30_000;
const PREVIEW_FIT_PADDING = 16;
// A phone's diagram in the page: a few connected keys at the size the
// full-screen viewer opens at (openingSize), never a microscopic whole.
const CROP_SCALE = 0.88;
const CROP_HEIGHT = 300;
const CROP_MARGIN = 22;
const INTERACTIVE_VIEWER_PROPS = {
  "aria-label": "Interactive diagram viewer",
  role: "region",
  tabIndex: 0,
};
// Only https://github.com links survive enforceSafeMermaidLinks; the carved
// keys are checked again before they become links.
const isGitHubLink = (href: string | null) => {
  if (!href) return false;
  try {
    const url = new URL(href);
    return url.protocol === "https:" && url.hostname === "github.com";
  } catch {
    return false;
  }
};

/** Reads the carved layout off a sanitized, laid-out Mermaid SVG. */
function readCarvedLayout(svg: SVGSVGElement, source: string): CarvedLayout {
  let layout: CarvedLayout;
  try {
    layout = extractLayout(svg, { source });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Couldn't read the diagram's layout: ${reason}`);
  }
  if (!layout.nodes.length)
    throw new Error("Couldn't read the diagram's layout: it has no parts.");
  return {
    ...layout,
    nodes: layout.nodes.map((node) =>
      isGitHubLink(node.href) ? node : { ...node, href: null },
    ),
  };
}

/** A linked key's file in the repository: …/blob/main/src/app.py → src/app.py. */
function repositoryPath(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.hostname !== "github.com") return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 5 || (parts[2] !== "blob" && parts[2] !== "tree"))
      return null;
    const path = parts.slice(4).map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
    return path.join("/") + (parts[2] === "tree" ? "/" : "");
  } catch {
    return null;
  }
}

interface PathTip {
  title: string;
  path: string;
}

const noSubscription = () => () => {};
/** ⌘ on Apple keyboards, Ctrl elsewhere (and on the server). */
function useZoomModifier() {
  return useSyncExternalStore(
    noSubscription,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"),
    () => "Ctrl",
  );
}

/**
 * A key picked by a tap, full screen: a ring around it and, under it, the
 * offer to open its file. Both keep their size on screen at any zoom
 * (use-mermaid-viewport.ts sets --view-scale on [data-view-scale]).
 */
function PickedKey({
  tile,
  href,
  left,
  top,
}: {
  tile: CarvedGeometry["tiles"][number];
  href: string;
  left: number;
  top: number;
}) {
  const name = tile.file ?? repositoryPath(href)?.split("/").pop() ?? "";
  return (
    <>
      <span
        className={styles.pickedRing}
        data-view-scale=""
        data-round={tile.round || undefined}
        style={{ left, top, width: tile.w, height: tile.h }}
        aria-hidden="true"
      />
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={styles.pickedOffer}
        data-view-scale=""
        data-picked-offer=""
        style={{ left: left + tile.w / 2, top: top + tile.h }}
      >
        Open {name || "on GitHub"}
        <ArrowUpRight size={14} strokeWidth={2.3} aria-hidden="true" />
      </a>
    </>
  );
}

const MermaidChart = ({
  chart,
  zoomingEnabled = true,
  onRenderError,
  onRenderComplete,
  containerClassName,
  diagramClassName,
  backgroundColor,
  fitToContainer = false,
  look = "carved",
  lampRef,
  onExpand,
  expanded = false,
  onCollapse,
  title,
}: MermaidChartProps) => {
  const carved = look === "carved";
  const viewing = zoomingEnabled || expanded;
  const inPage = zoomingEnabled && !expanded;
  // Full screen on a touch screen: the keys at the bottom, under the thumb.
  const touchSheet = expanded && !zoomingEnabled;
  const reportedRenderErrorRef = useRef<string | null>(null);
  const [renderMessage, setRenderMessage] = useState<string | null>(null);
  const [renderVersion, setRenderVersion] = useState(0);
  const [layout, setLayout] = useState<CarvedLayout | null>(null);
  const [width, setWidth] = useState(0);
  const [wheelHint, setWheelHint] = useState(false);
  const zoomModifier = useZoomModifier();
  const wheelHintTimer = useRef<number | null>(null);
  // "Click a part… · drag to move · Ctrl + scroll": until the first move.
  const [moved, setMoved] = useState(false);
  // Full screen on a phone: "Tap a part to select · pinch to zoom".
  const [touchHint, setTouchHint] = useState(false);
  // The phone's crop of the drawing in the page (set below, once carved).
  const cropRef = useRef<ReadingCrop | null>(null);
  const readCrop = useCallback(() => cropRef.current, []);
  const { resolvedTheme } = useTheme();
  // The carved diagram takes its colours from the page, so a theme change
  // never needs a new Mermaid render.
  const isDark = !carved && resolvedTheme === "dark";
  const fitPadding = viewing
    ? INTERACTIVE_FIT_PADDING
    : fitToContainer
      ? PREVIEW_FIT_PADDING
      : 0;
  // Said on the first plain wheel over the drawing (it scrolls the page),
  // then not again for a while: scrolling past it is not a question.
  const wheelHintHiddenAt = useRef(Number.NEGATIVE_INFINITY);
  const showWheelHint = useCallback(() => {
    const showing = wheelHintTimer.current !== null;
    if (!showing && Date.now() - wheelHintHiddenAt.current < WHEEL_HINT_REST_MS)
      return;
    setWheelHint(true);
    if (showing) window.clearTimeout(wheelHintTimer.current!);
    wheelHintTimer.current = window.setTimeout(() => {
      wheelHintTimer.current = null;
      wheelHintHiddenAt.current = Date.now();
      setWheelHint(false);
    }, WHEEL_HINT_MS);
  }, []);
  useEffect(
    () => () => {
      if (wheelHintTimer.current !== null)
        window.clearTimeout(wheelHintTimer.current);
    },
    [],
  );
  const {
    actualSize,
    adoptPointers,
    centerOn,
    containerRef,
    diagramRef,
    disconnectResizeObserver,
    fitDiagram,
    zoom,
    handleClickCapture,
    handleDragStart,
    handleKeyDown,
    handleLostPointerCapture,
    handlePointerCancel,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    interactionLayerRef,
    isPanZoomReady,
    placeAt,
    prepareForRender,
    stepZoom,
    refreshReading,
    syncViewMarks,
    watchView,
  } = useMermaidViewport({
    fitPadding,
    fitToContainer,
    onRenderComplete,
    renderVersion,
    zoomingEnabled: viewing,
    // Full screen with a mouse opens on the whole diagram. On a phone it
    // opens readable on the entry, a little under its own size; Fit shows
    // the whole map.
    openWhole: expanded && zoomingEnabled,
    openingSize: expanded ? 0.88 : 1,
    inPage,
    onPlainWheel: showWheelHint,
    toolbarInset: touchSheet ? BOTTOM_KEYS : TOP_KEYS,
    readingCrop: readCrop,
    onFirstMove: () => {
      setMoved(true);
      setTouchHint(false);
    },
  });

  const reportRenderError = useEffectEvent((message: string) => {
    onRenderError?.(message);
  });

  // The width the carving is chosen for. Held while the viewer is open, so
  // zooming and panning never re-carve under the reader. The viewer in the
  // page also has a height to fit: the window's, less room for the keys.
  const [roomHeight, setRoomHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const layer = interactionLayerRef.current;
    if (!carved || !layer) return;
    const update = () => {
      const next = Math.round(layer.clientWidth);
      if (next > 0) setWidth(next);
    };
    if (viewing) {
      setWidth((current) => current || Math.round(layer.clientWidth));
      if (inPage)
        setRoomHeight(
          (current) =>
            current ??
            Math.min(
              MAX_FRAME_HEIGHT,
              Math.max(
                MIN_ROOM_HEIGHT,
                window.innerHeight -
                  FRAME_CHROME -
                  (window.innerWidth > 1080 ? 0 : STACKED_KEYS),
              ),
            ),
        );
      return;
    }
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [carved, inPage, interactionLayerRef, viewing]);

  const measure = useTextMeasure();
  const carveScale = useMemo(
    () =>
      layout && measure && width > 0
        ? pickCarveScale(
            layout,
            measure,
            width - (roomHeight === null ? 0 : fitPadding * 2),
            roomHeight === null
              ? undefined
              : roomHeight - fitPadding * 2 - TOP_KEYS.top,
          )
        : null,
    [fitPadding, layout, measure, roomHeight, width],
  );
  const geometry = useMemo(
    () =>
      layout && measure && carveScale !== null
        ? carveForViewer(layout, carveScale, measure)
        : null,
    [layout, measure, carveScale],
  );
  // The in-page viewer's height (see getDeskOpening): the room the window
  // leaves, or less for a diagram that opens whole and is shorter.
  const frameHeight = useMemo(() => {
    if (!geometry || !(width > 0) || roomHeight === null) return null;
    const size = canvasSize(geometry);
    const pads = fitPadding * 2 + TOP_KEYS.top;
    const opening = getDeskOpening(
      Math.min(
        (width - fitPadding * 2) / size.width,
        (roomHeight - pads) / size.height,
      ),
    );
    const height = opening.whole
      ? Math.min(roomHeight, size.height * opening.scale + pads)
      : roomHeight;
    return Math.round(
      Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, height)),
    );
  }, [fitPadding, geometry, roomHeight, width]);
  // On a touch screen the page shows a readable handful of keys, picked as
  // the home page picks them (frameFew), and Explore shows the rest.
  const cropping =
    carved && Boolean(onExpand) && !zoomingEnabled && !fitToContainer;
  const crop = useMemo(() => {
    if (!cropping || expanded || !geometry || !measure || !(width > 0))
      return null;
    const scale = CROP_SCALE;
    const room = Math.round(
      Math.min(CROP_HEIGHT, Math.max(200, window.innerHeight * 0.55)),
    );
    const area = {
      left: 0,
      top: 0,
      right: width / scale,
      bottom: room / scale,
    };
    // From the start of the flow: the keys nearest its entry, when a few of
    // them make a picture; any few otherwise.
    const early = Math.min(...geometry.tiles.map((tile) => tile.depth)) + 3;
    const near = new Set(
      geometry.tiles.filter((tile) => tile.depth <= early).map((t) => t.id),
    );
    const first = frameFew(
      {
        ...geometry,
        tiles: geometry.tiles.filter((tile) => near.has(tile.id)),
        grooves: geometry.grooves.filter(
          (groove) => near.has(groove.from) && near.has(groove.to),
        ),
      },
      area,
      { measure },
    );
    const firstShown = geometry.tiles.filter(
      (tile) => near.has(tile.id) && !first.hidden.has(tile.id),
    ).length;
    const framed =
      firstShown >= 3 ? first : frameFew(geometry, area, { measure });
    const hidden = new Set(framed.hidden);
    if (framed === first)
      for (const id of [
        ...geometry.tiles.filter((tile) => !near.has(tile.id)),
        ...geometry.grooves.filter(
          (groove) => !near.has(groove.from) || !near.has(groove.to),
        ),
      ].map((item) => item.id))
        hidden.add(id);
    const box = shownBox(geometry, hidden);
    if (!box) return null;
    const height = Math.min(room, Math.round(box.h * scale + CROP_MARGIN * 2));
    const ty = (height / scale - box.h) / 2 - box.y;
    const { x0, y0 } = geometry.bounds;
    return {
      hidden,
      shown: geometry.tiles.filter((tile) => !hidden.has(tile.id)).length,
      view: {
        x: (framed.tx + x0 - CANVAS_PAD) * scale,
        y: (ty + y0 - CANVAS_PAD) * scale,
        scale,
        height,
      },
    };
  }, [cropping, expanded, geometry, measure, width]);
  useEffect(() => {
    cropRef.current = crop?.view ?? null;
    if (!viewing) refreshReading();
  }, [crop, refreshReading, viewing]);
  // On a touch screen the drawing opens the full-screen viewer; it stays
  // mounted there (passive), so fingers that opened it keep their events.
  const explorable =
    Boolean(onExpand) &&
    carved &&
    !zoomingEnabled &&
    !fitToContainer &&
    isPanZoomReady;
  const canExplore = explorable && !viewing;

  // Keys rise once per diagram: for its first carving, not again when a
  // resize re-carves it.
  const [firstCarving, setFirstCarving] = useState<{
    layout: CarvedLayout;
    geometry: NonNullable<typeof geometry>;
  } | null>(null);
  if (geometry && layout && firstCarving?.layout !== layout)
    setFirstCarving({ layout, geometry });
  const rise =
    firstCarving?.layout !== layout || firstCarving.geometry === geometry;
  useLayoutEffect(() => {
    if (geometry) setRenderVersion((currentVersion) => currentVersion + 1);
  }, [geometry]);

  // ───── a linked key's full path, on hover (mouse only) ─────
  // Like a browser's link status line, beside the zoom keys in the band
  // the frame keeps clear for them: never over the diagram's keys or labels.
  const [tip, setTip] = useState<PathTip | null>(null);
  const tipTimer = useRef<number | null>(null);
  const tipShownAt = useRef(0);
  const tipTarget = useRef<Element | null>(null);
  const clearTip = useCallback(() => {
    if (tipTimer.current !== null) window.clearTimeout(tipTimer.current);
    tipTimer.current = null;
    tipTarget.current = null;
    setTip((current) => {
      if (current) tipShownAt.current = Date.now();
      return null;
    });
  }, []);
  useEffect(() => () => clearTip(), [clearTip]);
  const handleTipOver = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || !carved) return;
    const target =
      event.target instanceof Element
        ? event.target.closest("[data-diagram-canvas] a[href]")
        : null;
    if (target === tipTarget.current) return;
    clearTip();
    if (!target || event.buttons !== 0) return;
    const path = repositoryPath(target.getAttribute("href") ?? "");
    if (!path) return;
    tipTarget.current = target;
    const show = () => {
      tipTimer.current = null;
      if (tipTarget.current !== target || !target.isConnected) return;
      setTip({ title: target.querySelector("b")?.textContent ?? "", path });
    };
    // Once one is showing, the next follows at once.
    if (Date.now() - tipShownAt.current < 600) show();
    else tipTimer.current = window.setTimeout(show, TOOLTIP_DELAY_MS);
  };

  // ───── a finger on a key, full screen: the first tap picks it ─────
  // It lights its connections and offers its file; a second tap (or the
  // offer) opens it. A tap that opens a file you only meant to look at
  // loses your place.
  const [picked, setPicked] = useState<{
    tile: CarvedGeometry["tiles"][number];
    href: string;
  } | null>(null);
  if (picked && (!expanded || !geometry?.tiles.includes(picked.tile)))
    setPicked(null);
  const lastPointer = useRef<string>("mouse");
  const pickOnTap = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || !expanded || lastPointer.current === "mouse")
      return;
    if (
      event.target instanceof Element &&
      event.target.closest("[data-diagram-toolbar], [data-picked-offer]")
    )
      return;
    const key =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(
            "[data-diagram-canvas] a[href]",
          )
        : null;
    if (!key) {
      setPicked(null);
      return;
    }
    const href = key.getAttribute("href") ?? "";
    const title = key.querySelector("b")?.textContent ?? "";
    if (picked?.href === href && picked.tile.title === title) return;
    const tile = geometry?.tiles.find(
      (each) => each.href === href && each.title === title,
    );
    if (!tile) return;
    event.preventDefault();
    setTouchHint(false);
    setPicked({ tile, href });
    // Focus lights its connections (the carved renderer's own pour).
    key.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (picked) syncViewMarks();
  }, [picked, syncViewMarks]);

  // The overview map moves the view: a move of the reader's own.
  const centerOnFromMap = useCallback(
    (x: number, y: number, animate?: boolean) => {
      setMoved(true);
      centerOn(x, y, animate);
    },
    [centerOn],
  );

  // ───── a pinch on the page's drawing opens it full screen ─────
  // The second finger opens the viewer with the drawing exactly where it
  // was, and both fingers carry on pinching there.
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const handoff = useRef<DOMRect | null>(null);
  const [pinchOpened, setPinchOpened] = useState(false);
  if (pinchOpened && !expanded) setPinchOpened(false);
  const trackTouch = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch") return;
    if (event.type === "pointerup" || event.type === "pointercancel") {
      touches.current.delete(event.pointerId);
      if (!touches.current.size && !expanded) handoff.current = null;
      return;
    }
    if (!canExplore) return;
    if (event.type === "pointermove" && !touches.current.has(event.pointerId))
      return;
    touches.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    if (event.type !== "pointerdown" || touches.current.size !== 2) return;
    const canvas = diagramRef.current?.querySelector("[data-diagram-canvas]");
    if (!canvas || !onExpand) return;
    handoff.current = canvas.getBoundingClientRect();
    setPinchOpened(true);
    onExpand();
  };
  useEffect(() => {
    const rect = handoff.current;
    if (!expanded || !rect || !isPanZoomReady) return;
    handoff.current = null;
    placeAt(rect);
    adoptPointers(touches.current);
  }, [adoptPointers, expanded, isPanZoomReady, placeAt]);

  // ───── a tap on a part of the page's drawing ─────
  // It opens the viewer on that part, picked (its connections lit and its
  // file offered), exactly as a tap on it there does: one rule for a part,
  // in the page and full screen. A tap between parts opens the viewer as
  // the Explore key does.
  const focusTile = useRef<string | null>(null);
  const exploreAt = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const canvas = diagramRef.current?.querySelector<HTMLElement>(
      "[data-diagram-canvas]",
    );
    const box = canvas?.getBoundingClientRect();
    const canvasWidth = Number(canvas?.dataset.width);
    focusTile.current = null;
    if (geometry && box && canvasWidth > 0 && box.width > 0) {
      const zoom = box.width / canvasWidth;
      const x =
        (event.clientX - box.left) / zoom + geometry.bounds.x0 - CANVAS_PAD;
      const y =
        (event.clientY - box.top) / zoom + geometry.bounds.y0 - CANVAS_PAD;
      // A finger's width of slack around each part.
      const slack = 6 / zoom;
      const tile = geometry.tiles.find(
        (each) =>
          !crop?.hidden.has(each.id) &&
          x >= each.x - slack &&
          x <= each.x + each.w + slack &&
          y >= each.y - slack &&
          y <= each.y + each.h + slack,
      );
      focusTile.current = tile?.id ?? null;
    }
    onExpand?.();
  };
  useEffect(() => {
    const id = focusTile.current;
    if (!expanded || !id || !isPanZoomReady || !geometry) return;
    focusTile.current = null;
    const index = geometry.tiles.findIndex((tile) => tile.id === id);
    const tile = geometry.tiles[index];
    if (!tile) return;
    centerOn(
      tile.x - geometry.bounds.x0 + CANVAS_PAD + tile.w / 2,
      tile.y - geometry.bounds.y0 + CANVAS_PAD + tile.h / 2,
    );
    if (!tile.href) return;
    setPicked({ tile, href: tile.href });
    // Focus lights its connections (the carved renderer's own pour).
    const key = containerRef.current?.querySelectorAll<HTMLElement>(
      "[data-diagram-canvas] [data-depth]",
    )[index];
    if (key instanceof HTMLAnchorElement) key.focus({ preventScroll: true });
  }, [centerOn, containerRef, expanded, geometry, isPanZoomReady]);

  // Full screen on a phone: a one-line hint, once a visit, until the first
  // touch, its ✕ or a few seconds.
  useEffect(() => {
    if (!touchSheet || touchHintSaid) return;
    touchHintSaid = true;
    setTouchHint(true);
    const timer = window.setTimeout(() => setTouchHint(false), TOUCH_HINT_MS);
    return () => {
      window.clearTimeout(timer);
      setTouchHint(false);
    };
  }, [touchSheet]);

  // iOS Safari zooms the whole page on a pinch unless its gesture events
  // and two-finger moves are refused. Over the page's drawing one finger
  // still scrolls the page; full screen, nothing behind the sheet moves.
  useEffect(() => {
    const target = expanded
      ? containerRef.current
      : canExplore
        ? interactionLayerRef.current
        : null;
    if (!target) return;
    const refuse = (event: Event) => event.preventDefault();
    const onTouchMove = (event: TouchEvent) => {
      if (event.cancelable && (expanded || event.touches.length > 1))
        event.preventDefault();
    };
    const options = { passive: false };
    for (const type of ["gesturestart", "gesturechange", "gestureend"])
      target.addEventListener(type, refuse, options);
    target.addEventListener("touchmove", onTouchMove, options);
    return () => {
      for (const type of ["gesturestart", "gesturechange", "gestureend"])
        target.removeEventListener(type, refuse);
      target.removeEventListener("touchmove", onTouchMove);
    };
  }, [canExplore, containerRef, expanded, interactionLayerRef]);

  // ───── full screen: a modal sheet of its own ─────
  const closeRef = useRef<HTMLButtonElement>(null);
  const exploreRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const collapse = useEffectEvent(() => onCollapse?.());
  const focusOpener = useCallback(() => {
    (exploreRef.current ?? expandRef.current)?.focus({ preventScroll: true });
  }, []);
  // The page holds still under the sheet. Pinning the body (not hiding
  // the root's overflow, which iOS Safari remembers: its bars stayed solid
  // after the sheet closed) and putting everything back on close.
  useScrollLock(expanded);
  useEffect(() => {
    if (!expanded) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        collapse();
      }
    };
    // Focus never wanders to the page behind (a click there, a screen
    // reader's own navigation): it comes back to Close.
    const onFocusIn = (event: FocusEvent) => {
      const sheet = containerRef.current;
      if (
        sheet &&
        event.target instanceof Node &&
        !sheet.contains(event.target)
      )
        closeRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
      // Back to the key that opened it.
      requestAnimationFrame(focusOpener);
    };
  }, [containerRef, expanded, focusOpener]);
  // Tab stays inside the full-screen viewer.
  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!expanded || event.key !== "Tab") return;
    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], [tabindex="0"]',
      ),
    ).filter((element) => element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  useEffect(() => {
    let cancelled = false;

    const baseConfig = buildMermaidConfig({ isDark, backgroundColor });

    const renderDiagram = async () => {
      const mermaidElement = diagramRef.current;
      if (!(mermaidElement instanceof HTMLDivElement)) return;

      setRenderMessage(null);
      prepareForRender();
      mermaid.initialize(baseConfig);
      mermaidElement.removeAttribute("data-processed");
      const renderTarget = createHiddenRenderTarget(
        Math.round(
          mermaidElement.getBoundingClientRect().width ||
            containerRef.current?.getBoundingClientRect().width ||
            window.innerWidth,
        ),
      );

      try {
        const renderId = `gitdiagram-${Math.random().toString(36).slice(2)}`;
        const safeChart = sanitizeMermaidSourceForRender(chart);
        const { svg, bindFunctions } = await withDomNodesSerializingSafely(() =>
          mermaid.render(renderId, safeChart, renderTarget),
        );
        if (cancelled) return;

        if (carved) {
          // Lay the sanitized SVG out where nobody sees it, read the carved
          // layout off it, and draw that instead.
          const layoutOf = (markup: string) => {
            const stage = document.createElement("div");
            renderTarget.append(stage);
            stage.innerHTML = DOMPurify.sanitize(
              markup,
              MERMAID_SVG_SANITIZE_OPTIONS,
            );
            enforceSafeMermaidLinks(stage);
            const svgElement = stage.querySelector("svg");
            if (!(svgElement instanceof SVGSVGElement))
              throw new Error("Mermaid returned no SVG.");
            const read = readCarvedLayout(svgElement, safeChart);
            stage.remove();
            return read;
          };
          let nextLayout = layoutOf(svg);
          // A part with many connections draws as a bundle of long parallel
          // lines: lay it out again with them sharing trunks.
          if (bundledLength(nextLayout) > BUNDLED_LAYOUT) {
            mermaid.initialize(
              buildMermaidConfig({ isDark, backgroundColor, mergeEdges: true }),
            );
            const merged = await withDomNodesSerializingSafely(() =>
              mermaid.render(`${renderId}-merged`, safeChart, renderTarget),
            );
            if (cancelled) return;
            nextLayout = layoutOf(merged.svg);
          }
          setLayout(nextLayout);
          return;
        }

        mermaidElement.textContent = "";
        mermaidElement.innerHTML = DOMPurify.sanitize(
          svg,
          MERMAID_SVG_SANITIZE_OPTIONS,
        );
        enforceSafeMermaidLinks(mermaidElement);
        bindFunctions?.(mermaidElement);
        setRenderVersion((currentVersion) => currentVersion + 1);
      } catch (error) {
        if (cancelled) return;
        console.error("Mermaid render failed:", error);
        const message =
          error instanceof Error
            ? error.message
            : "Unknown Mermaid render error.";
        setRenderMessage(`Mermaid render failed: ${message}`);
        const reportKey = `${chart}::${message}`;
        if (reportedRenderErrorRef.current !== reportKey) {
          reportedRenderErrorRef.current = reportKey;
          reportRenderError(message);
        }
      } finally {
        renderTarget.remove();
      }
    };

    void renderDiagram();

    return () => {
      cancelled = true;
      disconnectResizeObserver();
    };
  }, [
    backgroundColor,
    carved,
    chart,
    containerRef,
    diagramRef,
    disconnectResizeObserver,
    isDark,
    prepareForRender,
  ]);

  return (
    <div
      ref={containerRef}
      className={cn(
        "w-full p-4",
        styles.canvasHost,
        inPage && styles.frame,
        !carved && inPage && "h-[70vh] max-h-[52rem] min-h-[22rem]",
        containerClassName,
        expanded && styles.expanded,
      )}
      style={
        inPage && carved && frameHeight
          ? ({ "--frame-h": `${frameHeight}px` } as CSSProperties)
          : undefined
      }
      data-look={look}
      data-zooming={viewing}
      data-expanded={expanded || undefined}
      data-pinch-opened={(expanded && pinchOpened) || undefined}
      {...(expanded
        ? {
            role: "dialog",
            "aria-modal": true,
            "aria-label": title ? `${title} diagram` : "Diagram",
          }
        : {})}
      onKeyDown={trapFocus}
    >
      {expanded && (
        <div className={styles.expandedBar}>
          <p className={styles.expandedTitle}>
            <span>Architecture diagram</span>
            {title && <strong>{title}</strong>}
          </p>
          <button
            ref={closeRef}
            type="button"
            className={`e6-key-quiet ${styles.close}`}
            onClick={onCollapse}
          >
            <X size={17} strokeWidth={2.2} aria-hidden="true" />
            Close
          </button>
        </div>
      )}
      {renderMessage && (
        <p
          className="mb-3 rounded-xl px-3.5 py-2.5 font-mono text-[12px] leading-5 text-[var(--e6-danger)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--e6-danger)_30%,transparent)]"
          data-render-error=""
        >
          {renderMessage}
        </p>
      )}
      <div
        ref={interactionLayerRef}
        {...(viewing ? INTERACTIVE_VIEWER_PROPS : {})}
        onKeyDown={handleKeyDown}
        className={cn(
          "relative h-full",
          viewing && !inPage
            ? "touch-none"
            : // Fingers scroll the page over the drawing. Where a pinch can
              // open the viewer it is the diagram's, never the page's.
              onExpand && carved && !zoomingEnabled && !fitToContainer
              ? "touch-pan-x touch-pan-y"
              : "touch-pan-x touch-pan-y touch-pinch-zoom",
          (viewing || fitToContainer) && "overflow-hidden",
          viewing &&
            "cursor-grab select-none data-[dragging=true]:cursor-grabbing [&_*]:select-none",
          viewing &&
            !carved &&
            "rounded-xl border border-black/12 bg-white/30 dark:border-white/12 dark:bg-white/[0.03]",
        )}
        data-diagram-viewer=""
        // A phone's crop sits in the same tray as the viewer.
        data-cropped={crop ? "" : undefined}
        onClickCapture={(event) => {
          handleClickCapture(event);
          pickOnTap(event);
        }}
        onDragStart={handleDragStart}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerCancel={(event) => {
          clearTip();
          trackTouch(event);
          handlePointerCancel(event);
        }}
        onPointerDown={(event) => {
          lastPointer.current = event.pointerType;
          clearTip();
          handlePointerDown(event);
          trackTouch(event);
        }}
        onPointerMove={(event) => {
          trackTouch(event);
          handlePointerMove(event);
        }}
        onPointerUp={(event) => {
          trackTouch(event);
          handlePointerUp(event);
        }}
        onPointerOver={viewing ? handleTipOver : undefined}
        onPointerLeave={viewing ? clearTip : undefined}
        onWheel={tip ? clearTip : undefined}
      >
        {viewing && (
          <MermaidDiagramToolbar
            zoom={zoom}
            isPanZoomReady={isPanZoomReady}
            placement={touchSheet ? "bottom" : "top"}
            onFit={() => {
              setMoved(true);
              // The whole map: a picked part's offer would cover it.
              setPicked(null);
              fitDiagram(true, true);
            }}
            onActualSize={() => {
              setMoved(true);
              actualSize();
            }}
            onZoomIn={() => stepZoom(1)}
            onZoomOut={() => stepZoom(-1)}
            onExpand={!expanded && onExpand && carved ? onExpand : undefined}
            expandRef={expandRef}
            status={
              zoomingEnabled && carved ? (
                <p
                  className={styles.caption}
                  data-file={tip ? "" : undefined}
                  data-rest={(!tip && moved) || undefined}
                  aria-hidden="true"
                >
                  {tip ? (
                    <>
                      {tip.title && <b>{tip.title}</b>}
                      <code>{tip.path}</code>
                      <ArrowUpRight size={13} strokeWidth={2.2} />
                    </>
                  ) : (
                    <span>
                      Click a part to open its file · drag to move ·{" "}
                      <kbd>{zoomModifier}</kbd> + scroll to zoom
                    </span>
                  )}
                </p>
              ) : undefined
            }
          />
        )}
        <div
          ref={diagramRef}
          className={cn(
            "mermaid text-foreground",
            !isPanZoomReady && "invisible",
            carved
              ? !viewing && !fitToContainer && "mx-auto"
              : "[&_svg]:mx-auto [&_svg]:block [&_svg]:max-w-full [&_svg]:overflow-visible",
            !carved && viewing && "[&_svg]:h-auto [&_svg]:w-auto",
            !carved && !viewing && "[&_svg]:h-auto",
            crop && "overflow-hidden",
            diagramClassName,
          )}
        >
          {carved && geometry && (
            <CarvedCanvas
              geometry={geometry}
              rise={rise}
              lamp={lampRef}
              hidden={crop?.hidden}
            />
          )}
          {picked && geometry && (
            <PickedKey
              tile={picked.tile}
              href={picked.href}
              left={picked.tile.x - geometry.bounds.x0 + CANVAS_PAD}
              top={picked.tile.y - geometry.bounds.y0 + CANVAS_PAD}
            />
          )}
        </div>
        {viewing && carved && (
          // Where the drawing runs on past the frame, its edge fades
          // (use-mermaid-viewport.ts marks the sides: data-more).
          <span className={styles.edges} aria-hidden="true" />
        )}
        {zoomingEnabled && carved && geometry && isPanZoomReady && (
          <DiagramOverview
            geometry={geometry}
            watchView={watchView}
            centerOn={centerOnFromMap}
          />
        )}
        {touchSheet && (
          <p
            className={styles.touchHint}
            data-visible={touchHint}
            aria-hidden={!touchHint}
          >
            <span>Tap a part to select · pinch to zoom</span>
            <button
              type="button"
              aria-label="Hide the hint"
              tabIndex={touchHint ? 0 : -1}
              onClick={() => setTouchHint(false)}
            >
              <X size={14} strokeWidth={2.3} aria-hidden="true" />
            </button>
          </p>
        )}
        {inPage && (
          <span
            className={styles.wheelHint}
            data-visible={wheelHint}
            aria-hidden="true"
          >
            Hold {zoomModifier} and scroll to zoom
          </span>
        )}
        {explorable && (
          // The whole drawing is a target too: a tap on a part too small to
          // read never opens its file by mistake.
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.exploreArea}
            data-passive={!canExplore || undefined}
            onClick={canExplore ? exploreAt : undefined}
          />
        )}
      </div>
      {canExplore && (
        <button
          ref={exploreRef}
          type="button"
          className={`e6-key ${styles.explore}`}
          data-explore-key=""
          aria-label="Explore the diagram full screen"
          onClick={onExpand}
        >
          <Expand size={16} strokeWidth={2.3} aria-hidden="true" />
          <span>Explore diagram</span>
          <small>
            {crop && geometry && crop.shown < geometry.tiles.length
              ? `All ${geometry.tiles.length} parts`
              : "Pinch, pan, open files"}
          </small>
        </button>
      )}
    </div>
  );
};

export default MermaidChart;
