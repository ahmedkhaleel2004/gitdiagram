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
  pickCompactCarving,
  VIEWER_TEXT,
} from "~/components/mermaid-diagram-carved";
import { MermaidDiagramToolbar } from "~/components/mermaid-diagram-toolbar";
import {
  ExploreEdgeSwitcher,
  useExploreEdge,
} from "~/components/explore-edge-switcher";
import { useWideView } from "~/components/wide-view-switcher";
import { wideViewLayout, wideViewReading } from "~/features/diagram/wide-views";
import {
  createHiddenRenderTarget,
  withDomNodesSerializingSafely,
} from "~/components/mermaid-diagram-helpers";
import type { CarvedGeometry } from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { extractLayout } from "~/features/diagram/extract-layout";
import { keepLayout, readLayout } from "~/features/diagram/layout-cache";
import {
  buildMermaidConfig,
  MERMAID_SVG_SANITIZE_OPTIONS,
} from "~/features/diagram/mermaid-config";
import {
  enforceSafeMermaidLinks,
  sanitizeMermaidSourceForRender,
} from "~/features/diagram/mermaid-security";
import { useMermaidViewport } from "~/hooks/use-mermaid-viewport";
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
  /**
   * Keep (and reuse) this diagram's layout in the browser
   * (layout-cache.ts). Only for a diagram served from the public store.
   */
  keepLayout?: boolean;
}

const INTERACTIVE_FIT_PADDING = 24;
// With no card around the diagram (every layout but "In a card").
const BARE_FIT_PADDING = 8;
// The in-page viewer opens on the whole diagram, fitted across the page.
// One that fits in the window under the page's header and the
// repository's keys (FRAME_CHROME; the keys stack under the name below
// 1080px) at WHOLE_READABLE or more takes the frame it needs there. A
// taller one would draw its names too small that way: its frame grows
// past the window, at READING_SCALE (or across the page, if smaller), and
// the page scrolls on to the rest. Keep in step with .frame
// (mermaid-diagram.module.css).
const MIN_FRAME_HEIGHT = 360;
const MAX_FRAME_HEIGHT = 2600;
const MIN_ROOM_HEIGHT = 420;
const MAX_ROOM_HEIGHT = 1100;
const FRAME_CHROME = 236;
const STACKED_KEYS = 56;
const WHOLE_READABLE = 0.72;
const READING_SCALE = 0.82;
// How a wide diagram opens (features/diagram/wide-views.ts, `reading`):
// "zoom" and "compactZoom" never open under READABLE_FLOOR (names about
// 11.5px): too big for that, it opens on its entry with the rest past the
// frame; "compact" and "compactZoom" carve it narrower and taller first
// (pickCompactCarving).
const READABLE_FLOOR = 0.82;
const FLOOR_SLACK = 0.04;
// The viewer's keys take this much room at its top (in the page) or its
// bottom (full screen), past the fit padding: a fit leaves it clear.
const TOP_KEYS = { top: 40, bottom: 0 };
const BOTTOM_KEYS = { top: 0, bottom: 44 };
// Full screen on a phone with the drawing the whole height (?edge=fade):
// the title's bar over its top and the keys over its bottom, past the
// screen's safe areas (keep in step with mermaid-diagram.module.css).
const FADE_BAR = 58;
const FADE_KEYS = 60;
const TOOLTIP_DELAY_MS = 120;
// Full screen on a phone: how long its one-line hint stays.
const TOUCH_HINT_MS = 5000;
// Said once a visit: the hint full screen on a phone.
let touchHintSaid = false;
const WHEEL_HINT_MS = 1400;
const WHEEL_HINT_REST_MS = 30_000;
const PREVIEW_FIT_PADDING = 16;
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
  return withGitHubLinksOnly(layout);
}

/** Only GitHub links survive, as keys (a kept layout is checked again). */
function withGitHubLinksOnly(layout: CarvedLayout): CarvedLayout {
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

/**
 * Safari on an iPhone tints the bands behind its status bar and toolbar
 * from a layer fixed to the screen's edges, and keeps that tint while the
 * layer stays in the page, even once it is no longer fixed (the full-screen
 * viewer is the page's own drawing, put back in place): flat bands over the
 * page's texture. A fixed layer coming and going makes it look again; this
 * one is all but clear and lasts two frames.
 */
function refreshSafariBars() {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;pointer-events:none;" +
    "background-color:rgb(227 210 248 / 0.02)";
  document.body.append(layer);
  requestAnimationFrame(() => requestAnimationFrame(() => layer.remove()));
}

/** The screen's safe areas (the notch, the home bar), in px. */
function readSafeInsets() {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;" +
    "padding-top:env(safe-area-inset-top,0px);" +
    "padding-bottom:env(safe-area-inset-bottom,0px)";
  document.body.append(probe);
  const style = getComputedStyle(probe);
  const insets = {
    top: Number.parseFloat(style.paddingTop) || 0,
    bottom: Number.parseFloat(style.paddingBottom) || 0,
  };
  probe.remove();
  return insets;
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

/** "owner/repo" as the page writes it: the owner muted, the name in ink. */
function ExpandedTitle({ title }: { title: string }) {
  const slash = title.indexOf("/");
  if (slash < 0) return <strong>{title}</strong>;
  return (
    <strong>
      <span>{title.slice(0, slash + 1)}</span>
      {title.slice(slash + 1)}
    </strong>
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
  keepLayout: keepsLayout = false,
}: MermaidChartProps) => {
  const carved = look === "carved";
  const viewing = zoomingEnabled || expanded;
  const inPage = zoomingEnabled && !expanded;
  // Full screen on a touch screen: the keys at the bottom, under the thumb.
  const touchSheet = expanded && !zoomingEnabled;
  // How it meets the screen's edges there (?edge=, on trial).
  const edge = useExploreEdge();
  const fade = touchSheet && edge === "fade";
  // Read on a touch screen before the viewer opens: it fits the drawing
  // clear of them from its first frame.
  const [safe, setSafe] = useState({ top: 0, bottom: 0 });
  useEffect(() => {
    if (zoomingEnabled) return;
    const read = () =>
      setSafe((current) => {
        const next = readSafeInsets();
        return next.top === current.top && next.bottom === current.bottom
          ? current
          : next;
      });
    read();
    window.addEventListener("orientationchange", read);
    return () => window.removeEventListener("orientationchange", read);
  }, [zoomingEnabled]);
  const reportedRenderErrorRef = useRef<string | null>(null);
  const openFloorRef = useRef(0);
  const readOpenFloor = useCallback(() => openFloorRef.current, []);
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
  const { resolvedTheme } = useTheme();
  // The carved diagram takes its colours from the page, so a theme change
  // never needs a new Mermaid render.
  const isDark = !carved && resolvedTheme === "dark";
  // How the page holds the diagram (?view=, the switcher pill): with no
  // card around it, it may come closer to the page's own gutter.
  const wideView = useWideView();
  const reading = wideViewReading(wideView);
  const holder = wideViewLayout(wideView);
  const fitPadding = viewing
    ? inPage && holder !== "card"
      ? BARE_FIT_PADDING
      : INTERACTIVE_FIT_PADDING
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
    // With a mouse, full screen or (carved) in the page, where its frame is
    // sized for it, it opens on the whole diagram. Full screen on a phone
    // it opens readable on the entry, a little under its own size; Fit
    // shows the whole map.
    openWhole: zoomingEnabled && (expanded || carved),
    openingSize: expanded ? 0.88 : 1,
    openFloor: readOpenFloor,
    inPage,
    onPlainWheel: showWheelHint,
    toolbarInset: fade
      ? { top: safe.top + FADE_BAR, bottom: safe.bottom + FADE_KEYS }
      : touchSheet
        ? BOTTOM_KEYS
        : TOP_KEYS,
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
              MAX_ROOM_HEIGHT,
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

  const measure = useTextMeasure(VIEWER_TEXT);
  const compact =
    (reading === "compact" || reading === "compactZoom") && roomHeight !== null;
  const floored =
    (reading === "compactZoom" || reading === "zoom") && roomHeight !== null;
  // The first screen, like a map: the frame is the window's room.
  const screenFrame = holder === "screen";
  const compactCarving = useMemo(
    () =>
      compact && layout && measure && width > 0
        ? pickCompactCarving(
            layout,
            measure,
            width - fitPadding * 2,
            MAX_FRAME_HEIGHT - fitPadding * 2 - TOP_KEYS.top,
          )
        : null,
    [compact, fitPadding, layout, measure, width],
  );
  // The room it is carved for, as plain numbers: opening or closing the
  // viewer changes its padding but not this room, and must never carve the
  // diagram again (five trial carvings: a visible hitch on a phone).
  const carveWidth = width - (roomHeight === null ? 0 : fitPadding * 2);
  const carveHeight =
    roomHeight === null
      ? undefined
      : roomHeight - fitPadding * 2 - TOP_KEYS.top;
  const carveScale = useMemo(
    () =>
      layout && measure && width > 0 && !compact
        ? pickCarveScale(layout, measure, carveWidth, carveHeight)
        : null,
    [carveHeight, carveWidth, compact, layout, measure, width],
  );
  const geometry = useMemo(
    () =>
      compactCarving
        ? compactCarving.geometry
        : layout && measure && carveScale !== null
          ? carveForViewer(layout, carveScale, measure)
          : null,
    [compactCarving, layout, measure, carveScale],
  );
  // The in-page viewer's height: the whole diagram fitted across the
  // page, in the room the window leaves, or past it (at READING_SCALE)
  // when that would draw its names too small. Shorter diagrams take only
  // their own height.
  const { frameHeight, openFloor } = useMemo(() => {
    if (!geometry || !(width > 0) || roomHeight === null)
      return { frameHeight: null, openFloor: 0 };
    const size = canvasSize(geometry);
    const pads = fitPadding * 2 + TOP_KEYS.top;
    const across = Math.min(1, (width - fitPadding * 2) / size.width);
    const inRoom = Math.min(across, (roomHeight - pads) / size.height);
    // Filling the first screen: the window's room, opened at the floor on
    // its entry whenever the whole would draw its names small.
    if (screenFrame)
      return {
        frameHeight: Math.round(roomHeight),
        openFloor: inRoom < READABLE_FLOOR - FLOOR_SLACK ? READABLE_FLOOR : 0,
      };
    // Too wide to read across the page: open at the floor, on its entry,
    // the frame as tall as the drawing is at that zoom.
    // (A fit that reads nearly as well is left whole: no crop for a hair.)
    const wide = floored && across < READABLE_FLOOR - FLOOR_SLACK;
    const scale = wide
      ? READABLE_FLOOR
      : inRoom >= WHOLE_READABLE
        ? inRoom
        : Math.min(across, READING_SCALE);
    return {
      frameHeight: Math.round(
        Math.min(
          MAX_FRAME_HEIGHT,
          Math.max(MIN_FRAME_HEIGHT, size.height * scale + pads),
        ),
      ),
      openFloor: wide ? READABLE_FLOOR : 0,
    };
  }, [fitPadding, floored, geometry, roomHeight, screenFrame, width]);
  // Read by the viewer when it opens (it is set up before the carving).
  useLayoutEffect(() => {
    openFloorRef.current = expanded ? 0 : openFloor;
  }, [expanded, openFloor]);
  // A view switched in place: once its frame has its new height, the
  // diagram opens afresh in it.
  const shownView = useRef(wideView);
  const refitForView = useEffectEvent(() => {
    if (isPanZoomReady && inPage) fitDiagram();
  });
  useEffect(() => {
    if (shownView.current === wideView) return;
    shownView.current = wideView;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(refitForView);
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [wideView, frameHeight, geometry]);
  // On a touch screen the page shows the whole drawing across its width,
  // and Explore opens it full screen to read. Laid out again whenever it is
  // carved again.
  useEffect(() => {
    if (!viewing && geometry) refreshReading();
  }, [geometry, refreshReading, viewing]);
  // On a touch screen the drawing opens the full-screen viewer; it stays
  // mounted there (passive), so fingers that opened it keep their events.
  const explorable =
    Boolean(onExpand) &&
    carved &&
    !zoomingEnabled &&
    !fitToContainer &&
    isPanZoomReady;
  const canExplore = explorable && !viewing;
  // Full screen on a touch screen the page is not pinned under the sheet
  // (pinning it lays the whole page out again going in and coming out: a
  // hitch each way); the sheet holds every touch itself. The drawing's place
  // in the page keeps its height meanwhile, so nothing under it moves and
  // the page never scrolls back.
  const heldHeight = useRef(0);
  const expand = useCallback(() => {
    heldHeight.current = containerRef.current?.offsetHeight ?? 0;
    onExpand?.();
  }, [containerRef, onExpand]);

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
    expand();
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
          x >= each.x - slack &&
          x <= each.x + each.w + slack &&
          y >= each.y - slack &&
          y <= each.y + each.h + slack,
      );
      focusTile.current = tile?.id ?? null;
    }
    expand();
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
  useScrollLock(expanded && zoomingEnabled);
  useLayoutEffect(() => {
    const place = containerRef.current?.parentElement;
    if (!touchSheet || !place || !(heldHeight.current > 0)) return;
    place.style.setProperty("min-height", `${heldHeight.current}px`);
    return () => {
      place.style.removeProperty("min-height");
      refreshSafariBars();
    };
  }, [containerRef, touchSheet]);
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
      const targetWidth = Math.round(
        mermaidElement.getBoundingClientRect().width ||
          containerRef.current?.getBoundingClientRect().width ||
          window.innerWidth,
      );
      let renderTarget: HTMLDivElement | null = null;

      try {
        const safeChart = sanitizeMermaidSourceForRender(chart);
        const source = { chart: safeChart, dark: isDark, width: targetWidth };
        // Laid out in this browser before: draw that, without Mermaid or ELK.
        const known = carved && keepsLayout ? readLayout(source) : null;
        if (known) {
          setLayout(withGitHubLinksOnly(known));
          return;
        }
        mermaid.initialize(baseConfig);
        mermaidElement.removeAttribute("data-processed");
        const target = createHiddenRenderTarget(targetWidth);
        renderTarget = target;
        const renderId = `gitdiagram-${Math.random().toString(36).slice(2)}`;
        const { svg, bindFunctions } = await withDomNodesSerializingSafely(() =>
          mermaid.render(renderId, safeChart, target),
        );
        if (cancelled) return;

        if (carved) {
          // Lay the sanitized SVG out where nobody sees it, read the carved
          // layout off it, and draw that instead.
          const layoutOf = (markup: string) => {
            const stage = document.createElement("div");
            target.append(stage);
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
              mermaid.render(`${renderId}-merged`, safeChart, target),
            );
            if (cancelled) return;
            nextLayout = layoutOf(merged.svg);
          }
          setLayout(nextLayout);
          if (keepsLayout) keepLayout(source, nextLayout);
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
        renderTarget?.remove();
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
    keepsLayout,
    prepareForRender,
  ]);

  // The viewer's keys. On a touch screen they come after the drawing:
  // nothing new goes in ahead of its hundreds of parts as the viewer opens
  // (the site's "a part after a part" rules would make the browser work
  // all their styles out again). With a mouse they stay first, for the
  // keyboard.
  const toolbar = viewing ? (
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
      onExpand={!expanded && onExpand && carved ? expand : undefined}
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
            ) : inPage && openFloor > 0 && !moved ? (
              // Opened zoomed in to read, the rest past the frame.
              <span>
                <b>Zoomed in to read</b> · drag for the rest, or <b>Fit</b> to
                see all of it
              </span>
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
  ) : null;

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
      data-fullscreen={expanded || undefined}
      data-pinch-opened={(expanded && pinchOpened) || undefined}
      data-edge={touchSheet ? edge : undefined}
      {...(expanded
        ? {
            role: "dialog",
            "aria-modal": true,
            "aria-label": title ? `${title} diagram` : "Diagram",
          }
        : {})}
      onKeyDown={trapFocus}
    >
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
        data-cropped={(inPage && openFloor > 0) || undefined}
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
          // Never switched as a touch screen's viewer opens: a cursor (an
          // inherited property) or a rule for every part changing there
          // makes each of the drawing's hundreds of parts work its style
          // out again, a hitch on the way in. The carved drawing is never
          // selectable anyway.
          viewing &&
            zoomingEnabled &&
            "cursor-grab data-[dragging=true]:cursor-grabbing",
          (viewing || carved) && "select-none [&_*]:select-none",
          viewing &&
            !carved &&
            "rounded-xl border border-black/12 bg-white/30 dark:border-white/12 dark:bg-white/[0.03]",
        )}
        data-diagram-viewer=""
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
        {!touchSheet && toolbar}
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
            diagramClassName,
          )}
        >
          {carved && geometry && (
            <CarvedCanvas
              geometry={geometry}
              rise={rise}
              lamp={lampRef}
              reading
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
        {touchSheet && toolbar}
      </div>
      {/* After the drawing (see the toolbar), shown above it (CSS order). */}
      {expanded && (
        <div className={styles.expandedBar}>
          <p className={styles.expandedTitle}>
            {title && <ExpandedTitle title={title} />}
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
      {touchSheet && <ExploreEdgeSwitcher />}
      {/* The way in, over the drawing's start (on a touch screen). */}
      {canExplore && (
        <button
          ref={exploreRef}
          type="button"
          className={`e6-key-quiet ${styles.explore}`}
          data-explore-key=""
          aria-label="Explore the diagram full screen"
          onClick={expand}
        >
          <Expand size={16} strokeWidth={2.3} aria-hidden="true" />
          <span>Explore diagram</span>
          <small>Pinch, pan, open files</small>
        </button>
      )}
    </div>
  );
};

export default MermaidChart;
