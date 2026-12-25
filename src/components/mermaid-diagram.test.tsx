import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import MermaidChart from "~/components/mermaid-diagram";
import type * as LayoutCheck from "~/features/diagram/layout-check";
import {
  getDefaultDiagramScale,
  getDeskOpening,
  getPinchScaleFactor,
  getReadableScale,
  getZoomLimits,
  getWheelZoomScaleFactor,
  isLikelyTrackpadGesture,
  nextZoomStop,
  normalizeWheelDelta,
} from "~/components/mermaid-diagram-helpers";

const {
  extractLayoutMock,
  initializeMock,
  renderMock,
  resizeObserverObserveMock,
} = vi.hoisted(() => ({
  extractLayoutMock: vi.fn(),
  initializeMock: vi.fn(),
  renderMock: vi.fn().mockResolvedValue({
    svg: "<svg viewBox='0 0 100 100'><rect width='100' height='100' /></svg>",
  }),
  resizeObserverObserveMock: vi.fn(),
}));

const measureText = vi.hoisted(() => (text: string) => text.length * 6);

// jsdom has no fonts or layout: text is 6px a character, and the carved
// renderer is a list of its keys (src/components/e6 tests the real one).
vi.mock("~/components/e6/carved-diagram", () => ({
  useTextMeasure: () => measureText,
  CarvedDiagram: ({
    geometry,
  }: {
    geometry: {
      tiles: Array<{ id: string; title: string; href: string | null }>;
    };
  }) => (
    <div data-testid="carved">
      {geometry.tiles.map((tile) =>
        tile.href ? (
          <a key={tile.id} href={tile.href}>
            {tile.title}
          </a>
        ) : (
          <span key={tile.id}>{tile.title}</span>
        ),
      )}
    </div>
  ),
}));
vi.mock("~/features/diagram/extract-layout", () => ({
  extractLayout: extractLayoutMock,
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: initializeMock,
    render: renderMock,
  },
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));

// The browser's layout cache, kept in memory for the test (by diagram text).
// Like the real one, it checks a kept layout before giving it back.
const layoutStore = vi.hoisted(() => new Map<string, unknown>());
vi.mock("~/features/diagram/layout-cache", async () => {
  const { checkLayout } = await vi.importActual<typeof LayoutCheck>(
    "~/features/diagram/layout-check",
  );
  return {
    readLayout: (chart: string) => {
      const kept = layoutStore.get(chart);
      return kept ? (checkLayout(kept, chart).layout ?? null) : null;
    },
    keepLayout: (chart: string, layout: unknown) =>
      layoutStore.set(chart, layout),
  };
});

/** The zoom readout between − and +. */
const readout = () => document.querySelector("[data-zoom-readout]");

// A diagram whose parts the stored layouts below name, with its own link.
const LINKED_CHART = [
  "flowchart TD",
  "  api --> db",
  '  click api "https://github.com/acme/demo/blob/main/api.ts"',
].join("\n");

describe("MermaidChart", () => {
  afterEach(() => {
    cleanup();
    layoutStore.clear();
  });

  beforeAll(() => {
    class ResizeObserverMock {
      disconnect = vi.fn();
      observe = resizeObserverObserveMock;
      unobserve = vi.fn();
    }

    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    // The font diagrams are laid out in (compute-layout.ts) loads at once.
    vi.stubGlobal(
      "FontFace",
      class {
        load() {
          return Promise.resolve(this);
        }
      },
    );
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { add: vi.fn(), ready: Promise.resolve() },
    });

    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return 1000;
      },
    });

    Object.defineProperty(HTMLDivElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value() {
        return {
          bottom: 600,
          height: 600,
          left: 0,
          right: 1000,
          top: 0,
          width: 1000,
          x: 0,
          y: 0,
        };
      },
    });

    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = vi.fn();
    }

    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = vi.fn();
    }
  });

  beforeEach(() => {
    extractLayoutMock.mockReset();
    extractLayoutMock.mockImplementation(() => carvedLayout());
    initializeMock.mockClear();
    renderMock.mockClear();
    resizeObserverObserveMock.mockClear();
  });

  it("uses pure SVG labels so sanitization does not strip node text", async () => {
    render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
      />,
    );

    await waitFor(() => {
      expect(initializeMock).toHaveBeenCalledWith(
        expect.objectContaining({ htmlLabels: false }),
      );
    });
  });

  it("only gives clickable diagram nodes hover feedback", async () => {
    render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
      />,
    );

    await waitFor(() => {
      expect(initializeMock).toHaveBeenCalled();
    });

    const config = initializeMock.mock.calls.at(-1)?.[0] as
      { themeCSS?: string } | undefined;

    expect(config?.themeCSS).toContain(".clickable:hover > *");
    expect(config?.themeCSS).not.toContain(".node:hover");
    expect(config?.themeCSS).toContain("scale: 1.05");
    expect(config?.themeCSS).toContain("transition: scale 160ms");
    expect(config?.themeCSS).toContain("transform-origin: center");
    expect(config?.themeCSS).toContain(".clickable");
    expect(config?.themeCSS).toContain("cursor: pointer");
    expect(config?.themeCSS).toContain("prefers-reduced-motion: reduce");
  });

  it("allows two-axis panning and native pinch zoom in read-only mode", () => {
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
      />,
    );

    const interactionLayer = container.querySelector(".touch-pan-y");

    expect(interactionLayer).toBeInTheDocument();
    expect(interactionLayer).toHaveClass("touch-pan-x");
    expect(interactionLayer).toHaveClass("touch-pinch-zoom");
    expect(container.querySelector(".touch-none")).not.toBeInTheDocument();
  });

  it("can fit non-zoom diagrams into a fixed preview container", async () => {
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
        fitToContainer
        containerClassName="h-[248px] overflow-hidden p-0"
      />,
    );

    await waitFor(() => {
      const mermaid = container.querySelector(".mermaid");
      expect(mermaid).toBeInstanceOf(HTMLDivElement);
      expect((mermaid as HTMLDivElement).style.transform).toContain("scale(");
      expect((mermaid as HTMLDivElement).style.transform).not.toContain(
        "translate3d(0px, 0px, 0)",
      );
    });
  });

  it("keeps preview diagrams hidden until the initial fit has been applied", async () => {
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
        fitToContainer
        containerClassName="h-[248px] overflow-hidden p-0"
      />,
    );

    const mermaid = container.querySelector(".mermaid");
    expect(mermaid).toBeInstanceOf(HTMLDivElement);
    expect(mermaid).toHaveClass("invisible");

    await waitFor(() => {
      expect(mermaid).not.toHaveClass("invisible");
    });
  });

  it("renders into a hidden staging element before updating the visible container", async () => {
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
      />,
    );

    await waitFor(() => {
      expect(renderMock).toHaveBeenCalled();
    });

    const visibleMermaid = container.querySelector(".mermaid");
    const renderTarget = renderMock.mock.calls.at(-1)?.[2];

    expect(renderTarget).toBeInstanceOf(HTMLDivElement);
    expect(renderTarget).not.toBe(visibleMermaid);
    // The target is removed after the render, and jsdom gives a detached
    // element no computed style, so read the inline style it was given.
    const { style } = renderTarget as HTMLDivElement;
    expect(style.position).toBe("absolute");
    expect(style.visibility).toBe("hidden");
    expect(style.pointerEvents).toBe("none");
  });

  it("restores Element serialization after a successful Mermaid render", async () => {
    let serializationPatchWasActive = false;
    renderMock.mockImplementationOnce(async () => {
      serializationPatchWasActive = "toJSON" in Element.prototype;
      return {
        svg: "<svg viewBox='0 0 100 100'><rect width='100' height='100' /></svg>",
      };
    });

    render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
      />,
    );

    await waitFor(() => {
      expect(renderMock).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect("toJSON" in Element.prototype).toBe(false);
    });
    expect(serializationPatchWasActive).toBe(true);
  });

  it("restores Element serialization after a failed Mermaid render", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    let serializationPatchWasActive = false;
    renderMock.mockImplementationOnce(async () => {
      serializationPatchWasActive = "toJSON" in Element.prototype;
      throw new Error("ELK failed");
    });

    render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
      />,
    );

    expect(
      await screen.findByText("Mermaid render failed: ELK failed"),
    ).toBeInTheDocument();
    expect(serializationPatchWasActive).toBe(true);
    expect("toJSON" in Element.prototype).toBe(false);
    consoleError.mockRestore();
  });

  it("shows custom controls when interactive mode is enabled", async () => {
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled
      />,
    );

    await waitFor(() => {
      expect(readout()).toHaveTextContent(/^100%$/);
    });

    expect(
      screen.getByRole("region", { name: /interactive diagram viewer/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Zoom out")).toBeInTheDocument();
    expect(screen.getByLabelText("Zoom in")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /fit/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(resizeObserverObserveMock).toHaveBeenCalled();
    });
    expect(container.querySelector(".select-none")).toBeInTheDocument();
    // In the page, fingers keep scrolling it; only full screen takes them.
    expect(container.querySelector(".touch-none")).toBeNull();
    expect(container.querySelector(".touch-pan-y")).toBeInTheDocument();
  });

  it("lets a plain wheel scroll the page and zooms on a pinch or ⌘/Ctrl", async () => {
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled
      />,
    );
    const zoomIn = screen.getByLabelText("Zoom in");
    await waitFor(() => expect(zoomIn).toBeEnabled());
    const layer = container.querySelector(
      "[data-diagram-viewer]",
    ) as HTMLDivElement;
    // The drawing lands outside act, so the viewer's listeners can go on a
    // moment after the keys enable: the pinch is sent until one is heard.
    await waitFor(() => {
      const pinch = new WheelEvent("wheel", {
        deltaY: -100,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      layer.dispatchEvent(pinch);
      expect(pinch.defaultPrevented).toBe(true);
    });
    await waitFor(() => expect(readout()).toHaveTextContent(/^120%$/));

    const scroll = new WheelEvent("wheel", {
      deltaY: 100,
      bubbles: true,
      cancelable: true,
    });
    layer.dispatchEvent(scroll);
    expect(scroll.defaultPrevented).toBe(false);
    expect(readout()).toHaveTextContent(/^120%$/);
  });

  it("opens full screen as a dialog that closes on its key and on Escape", async () => {
    const onCollapse = vi.fn();
    render(
      <MermaidChart
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
        expanded
        onCollapse={onCollapse}
        title="acme/demo"
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "acme/demo diagram" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const close = screen.getByRole("button", { name: "Close" });
    await waitFor(() => expect(close).toHaveFocus());
    // On a touch screen the page holds still under it because the sheet
    // keeps every touch: the body is never pinned (pinning lays the whole
    // page out again, a hitch going in and out), nor the root's overflow
    // hidden (iOS Safari's bars depend on it).
    expect(document.body.style.position).toBe("");
    expect(document.documentElement.style.overflow).toBe("");
    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(move, "touches", { value: [{}] });
    dialog.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    fireEvent.click(close);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCollapse).toHaveBeenCalledTimes(2);
    expect(dialog.querySelector(".touch-none")).toBeInTheDocument();
  });

  it("pins the page under the full-screen viewer with a mouse", async () => {
    const { unmount } = render(
      <MermaidChart
        chart="flowchart TD\nA-->B"
        zoomingEnabled
        expanded
        title="acme/demo"
      />,
    );
    await screen.findByRole("dialog", { name: "acme/demo diagram" });
    // A wheel could scroll the page behind it otherwise.
    expect(document.body.style.position).toBe("fixed");
    unmount();
    expect(document.body.style.position).toBe("");
  });

  it("does not recompile the chart when interactive zoom is toggled", async () => {
    const onRenderComplete = vi.fn();
    const { rerender } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
        onRenderComplete={onRenderComplete}
      />,
    );

    await waitFor(() => {
      expect(renderMock).toHaveBeenCalledTimes(1);
      expect(onRenderComplete).toHaveBeenCalledTimes(1);
    });

    rerender(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled
        onRenderComplete={onRenderComplete}
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Zoom in")).toBeEnabled();
    });
    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(onRenderComplete).toHaveBeenCalledTimes(1);
  });

  it("opens full screen whole with a mouse", async () => {
    renderMock.mockResolvedValueOnce({
      svg: "<svg viewBox='0 0 2000 1000'><rect width='2000' height='1000' /></svg>",
    });
    render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled
        expanded
      />,
    );
    // The whole diagram, 952 of 2000 wide.
    await waitFor(() => expect(readout()).toHaveTextContent(/^48%$/));
  });

  it("pans the diagram after zooming in, full screen", async () => {
    renderMock.mockResolvedValueOnce({
      svg: "<svg viewBox='0 0 2000 1000'><rect width='2000' height='1000' /></svg>",
    });
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled={false}
        expanded
      />,
    );

    // On a touch screen, fitted whole (952 of 2000 wide) its text would be
    // under 8px: full screen opens readable, a little under its own size.
    await waitFor(() => {
      expect(readout()).toHaveTextContent(/^88%$/);
    });

    const mermaid = container.querySelector(".mermaid");
    expect(mermaid).toBeInstanceOf(HTMLDivElement);
    const zoomInButton = screen.getByLabelText("Zoom in");

    await waitFor(() => {
      expect(zoomInButton).toBeEnabled();
    });

    fireEvent.click(zoomInButton);

    await waitFor(() => {
      expect(readout()).toHaveTextContent(/^125%$/);
    });

    const initialTransform = (mermaid as HTMLDivElement).style.transform;
    const interactionLayer = (mermaid as HTMLDivElement).parentElement;
    expect(interactionLayer).toBeInstanceOf(HTMLDivElement);

    fireEvent.wheel(interactionLayer as HTMLDivElement, {
      deltaX: 12,
      deltaY: 30,
    });

    await waitFor(() => {
      expect((mermaid as HTMLDivElement).style.transform).not.toBe(
        initialTransform,
      );
    });
  });

  it("uses distance ratio for two-finger pinch zoom", () => {
    expect(getPinchScaleFactor(200, 300)).toBe(1.5);
    expect(getPinchScaleFactor(200, 100)).toBe(0.5);
    expect(getPinchScaleFactor(0, 100)).toBe(1);
  });

  it("treats desktop wheel input as zoom and small pixel deltas as trackpad pan", () => {
    expect(
      isLikelyTrackpadGesture({
        ctrlKey: false,
        deltaMode: 1,
        deltaX: 0,
        deltaY: -3,
        metaKey: false,
      }),
    ).toBe(false);

    expect(
      isLikelyTrackpadGesture({
        ctrlKey: false,
        deltaMode: 0,
        deltaX: 4,
        deltaY: 18,
        metaKey: false,
      }),
    ).toBe(true);

    expect(
      normalizeWheelDelta({
        deltaMode: 1,
        deltaY: -3,
      }),
    ).toBe(-48);

    expect(
      getWheelZoomScaleFactor({
        ctrlKey: true,
        deltaMode: 0,
        deltaY: -8,
        metaKey: false,
      }),
    ).toBeGreaterThan(
      getWheelZoomScaleFactor({
        ctrlKey: false,
        deltaMode: 0,
        deltaY: -8,
        metaKey: false,
      }),
    );
  });

  it("keeps tall default diagrams readable instead of shrinking them to viewport height", () => {
    expect(
      getDefaultDiagramScale({
        containerWidth: 1000,
        contentWidth: 320,
      }),
    ).toBeCloseTo(1.25);

    expect(
      getDefaultDiagramScale({
        containerWidth: 1000,
        contentWidth: 1600,
      }),
    ).toBeCloseTo(0.625);
  });

  it("steps the zoom keys back to where they started", () => {
    const limits = { min: 0.1, max: 4 };
    // From the opening zoom (an anchor) and back.
    for (const opening of [0.49, 0.58, 0.6, 0.73, 1]) {
      const anchors = [opening];
      const inStep = nextZoomStop(opening, 1, limits, anchors);
      expect(inStep).toBeGreaterThan(opening);
      expect(nextZoomStop(inStep, -1, limits, anchors)).toBeCloseTo(opening);
      const outStep = nextZoomStop(opening, -1, limits, anchors);
      expect(nextZoomStop(outStep, 1, limits, anchors)).toBeCloseTo(opening);
    }
    // Between round stops, + and − retrace each other too.
    expect(nextZoomStop(0.67, 1, limits)).toBe(0.8);
    expect(nextZoomStop(0.8, -1, limits)).toBe(0.67);
  });

  it("opens the page's viewer whole when it reads, else at 100%", () => {
    // Whole at 90%: whole.
    expect(getDeskOpening(0.9)).toEqual({ scale: 0.9, whole: true });
    // Small enough to fit whole, never past its own size.
    expect(getDeskOpening(1.6)).toEqual({ scale: 1, whole: true });
    // Whole would be 70%, too small to read: its own size, on its entry.
    expect(getDeskOpening(0.7)).toEqual({ scale: 1, whole: false });
    expect(getDeskOpening(0.3)).toEqual({ scale: 1, whole: false });
  });

  it("opens the viewer whole only when its text stays readable", () => {
    // Fitted whole, 16px labels at 1.5x: unchanged.
    expect(getReadableScale(1.5, 16)).toBe(1.5);
    // Fitted whole they would be 4px: open at 12px instead.
    expect(getReadableScale(0.25, 16)).toBeCloseTo(0.75);
    // Smaller source text needs a bigger scale for the same 12px.
    expect(getReadableScale(0.25, 12)).toBeCloseTo(1);
    // A huge diagram can still be read up close.
    expect(getZoomLimits(0.05).max).toBe(3);
    expect(getReadableScale(0.05, 16)).toBeCloseTo(0.75);
  });

  it("opens a large diagram readable instead of shrinking it whole", async () => {
    // 4000 wide in a 1000 x 600 viewer: fitting it whole would draw its 16px
    // labels at under 4px. It opens at its own size (100%), on its entry,
    // instead.
    renderMock.mockResolvedValueOnce({
      svg: "<svg viewBox='0 0 4000 1000'><rect width='4000' height='1000' /></svg>",
    });
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Zoom in")).toBeEnabled();
    });
    expect(readout()).toHaveTextContent(/^100%$/);
    const mermaid = container.querySelector(".mermaid") as HTMLDivElement;
    expect(mermaid.style.transform).toContain("scale(1)");
    // + then − comes back to where it opened.
    fireEvent.click(screen.getByLabelText("Zoom in"));
    await waitFor(() => expect(readout()).toHaveTextContent(/^125%$/));
    fireEvent.click(screen.getByLabelText("Zoom out"));
    await waitFor(() => expect(readout()).toHaveTextContent(/^100%$/));

    // Fit: the whole width, 952 of 4000.
    fireEvent.click(screen.getByRole("button", { name: /fit/i }));
    await waitFor(() => expect(readout()).toHaveTextContent(/^24%$/));
    // 100%: back to its own size.
    fireEvent.click(screen.getByRole("button", { name: /^100%/ }));
    await waitFor(() => expect(readout()).toHaveTextContent(/^100%$/));
  });

  it("resets back to fit when the fit button is pressed", async () => {
    const { container } = render(
      <MermaidChart
        look="mermaid"
        chart="flowchart TD\nA-->B"
        zoomingEnabled
      />,
    );

    await waitFor(() => {
      expect(readout()).toHaveTextContent(/^100%$/);
    });

    const zoomInButton = screen.getByLabelText("Zoom in");

    await waitFor(() => {
      expect(zoomInButton).toBeEnabled();
    });

    fireEvent.click(zoomInButton);

    await waitFor(() => {
      expect(readout()).toHaveTextContent(/^125%$/);
    });

    const fitButton = screen.getByRole("button", { name: /fit/i });

    await waitFor(() => {
      expect(fitButton).toBeEnabled();
    });

    fireEvent.click(fitButton);

    await waitFor(() => {
      expect(readout()).toHaveTextContent(/^100%$/);
    });

    const mermaid = container.querySelector(".mermaid");
    expect(mermaid).toBeInstanceOf(HTMLDivElement);
    expect((mermaid as HTMLDivElement).style.transform).not.toContain(
      "translate3d(0px, 0px, 0)",
    );
  });

  describe("carved", () => {
    it("draws the diagram carved from Mermaid's layout, with GitHub links only", async () => {
      extractLayoutMock.mockImplementation(() =>
        carvedLayout([
          {
            id: "api",
            title: "API",
            href: "https://github.com/acme/demo/blob/main/api.ts",
          },
          { id: "db", title: "Database", href: "javascript:alert(1)" },
          { id: "web", title: "Web", href: "https://evil.example/x" },
        ]),
      );
      const onRenderComplete = vi.fn();
      const { container } = render(
        <MermaidChart
          chart="flowchart TD\nA-->B"
          zoomingEnabled={false}
          onRenderComplete={onRenderComplete}
        />,
      );

      await waitFor(() => expect(onRenderComplete).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId("carved")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "API" })).toHaveAttribute(
        "href",
        "https://github.com/acme/demo/blob/main/api.ts",
      );
      expect(screen.queryByRole("link", { name: "Database" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Web" })).toBeNull();
      // Read from the sanitized SVG, laid out in the hidden target: never
      // put in the page.
      expect(container.querySelector(".mermaid svg")).toBeNull();
      const [svg, options] = extractLayoutMock.mock.calls[0]!;
      expect(svg).toBeInstanceOf(SVGSVGElement);
      expect(options).toEqual({ source: String.raw`flowchart TD\nA-->B` });
      // The carved look takes its colours from the page: Mermaid is always
      // laid out in its light theme.
      expect(initializeMock).toHaveBeenCalledWith(
        expect.objectContaining({ htmlLabels: false }),
      );
    });

    it("draws a diagram laid out before in this browser without Mermaid", async () => {
      extractLayoutMock.mockImplementation(() =>
        carvedLayout([
          {
            id: "api",
            title: "API",
            href: "https://github.com/acme/demo/blob/main/api.ts",
          },
          { id: "db", title: "Database", href: "javascript:alert(1)" },
        ]),
      );
      const first = vi.fn();
      render(
        <MermaidChart
          chart={LINKED_CHART}
          keepLayout
          onRenderComplete={first}
        />,
      );
      await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
      cleanup();
      renderMock.mockClear();
      extractLayoutMock.mockClear();
      // A kept layout's links are checked again before they become links.
      const [kept] = [...layoutStore.values()] as {
        nodes: { href: string | null }[];
      }[];
      kept!.nodes[1]!.href = "javascript:alert(1)";

      const again = vi.fn();
      render(
        <MermaidChart
          chart={LINKED_CHART}
          keepLayout
          onRenderComplete={again}
        />,
      );
      await waitFor(() => expect(again).toHaveBeenCalledTimes(1));
      expect(renderMock).not.toHaveBeenCalled();
      expect(extractLayoutMock).not.toHaveBeenCalled();
      expect(screen.getByRole("link", { name: "API" })).toHaveAttribute(
        "href",
        "https://github.com/acme/demo/blob/main/api.ts",
      );
      expect(screen.queryByRole("link", { name: "Database" })).toBeNull();
    });

    it("draws a stored layout without Mermaid, its links checked, and keeps it", async () => {
      renderMock.mockClear();
      const hash = "a".repeat(32);
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
          version: "",
          chartHash: hash,
          layout: carvedLayout([
            {
              id: "api",
              title: "API",
              href: "https://github.com/acme/demo/blob/main/api.ts",
            },
            { id: "db", title: "Database", href: "javascript:alert(1)" },
          ]),
        }),
      );
      try {
        const done = vi.fn();
        render(
          <MermaidChart
            chart={LINKED_CHART}
            keepLayout
            storedLayout={`/api/diagram-layout/acme/demo?v=&h=${hash}`}
            onRenderComplete={done}
          />,
        );
        await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
        expect(renderMock).not.toHaveBeenCalled();
        expect(screen.getByRole("link", { name: "API" })).toHaveAttribute(
          "href",
          "https://github.com/acme/demo/blob/main/api.ts",
        );
        expect(screen.queryByRole("link", { name: "Database" })).toBeNull();
        expect(layoutStore.size).toBe(1);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("lays the diagram out itself when the stored layout is missing, and says why", async () => {
      renderMock.mockClear();
      extractLayoutMock.mockImplementation(() => carvedLayout());
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          Response.json({ reason: "not laid out yet" }, { status: 404 }),
        );
      try {
        const done = vi.fn();
        render(
          <MermaidChart
            chart="flowchart TD\nA-->B"
            keepLayout
            storedLayout={`/api/diagram-layout/acme/demo?v=&h=${"b".repeat(32)}`}
            onRenderComplete={done}
          />,
        );
        await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
        expect(renderMock).toHaveBeenCalled();
        expect(info).toHaveBeenCalledWith(
          expect.stringContaining("404 not laid out yet"),
        );
      } finally {
        fetchSpy.mockRestore();
        info.mockRestore();
      }
    });

    it("never draws a stored layout of another diagram", async () => {
      renderMock.mockClear();
      extractLayoutMock.mockImplementation(() => carvedLayout());
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const hash = "c".repeat(32);
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
          version: "",
          chartHash: "d".repeat(32),
          layout: carvedLayout(),
        }),
      );
      try {
        const done = vi.fn();
        render(
          <MermaidChart
            chart="flowchart TD\nA-->B"
            keepLayout
            storedLayout={`/api/diagram-layout/acme/demo?v=&h=${hash}`}
            onRenderComplete={done}
          />,
        );
        await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
        expect(renderMock).toHaveBeenCalled();
        expect(info).toHaveBeenCalledWith(
          expect.stringContaining("laid out for another diagram"),
        );
      } finally {
        fetchSpy.mockRestore();
        info.mockRestore();
      }
    });

    it("keeps no layout for a diagram not served from the public store", async () => {
      extractLayoutMock.mockImplementation(() =>
        carvedLayout([{ id: "api", title: "API", href: null }]),
      );
      const first = vi.fn();
      render(
        <MermaidChart chart="flowchart TD\nA-->B" onRenderComplete={first} />,
      );
      await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
      expect(layoutStore.size).toBe(0);
      cleanup();
      layoutStore.set(String.raw`flowchart TD\nA-->B`, carvedLayout([]));
      renderMock.mockClear();
      const again = vi.fn();
      render(
        <MermaidChart chart="flowchart TD\nA-->B" onRenderComplete={again} />,
      );
      await waitFor(() => expect(again).toHaveBeenCalledTimes(1));
      expect(renderMock).toHaveBeenCalled();
    });

    it("reports a layout it cannot read as a render error, with the reason", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      extractLayoutMock.mockImplementation(() => {
        throw new Error("The diagram is not laid out yet.");
      });
      const onRenderError = vi.fn();
      const onRenderComplete = vi.fn();
      render(
        <MermaidChart
          chart="flowchart TD\nA-->B"
          onRenderError={onRenderError}
          onRenderComplete={onRenderComplete}
        />,
      );

      const message =
        "Couldn't read the diagram's layout: The diagram is not laid out yet.";
      expect(
        await screen.findByText(`Mermaid render failed: ${message}`),
      ).toBeInTheDocument();
      expect(onRenderError).toHaveBeenCalledWith(message);
      expect(onRenderComplete).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it("never shows an empty carving as a diagram", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      extractLayoutMock.mockImplementation(() => carvedLayout([]));
      const onRenderError = vi.fn();
      render(
        <MermaidChart chart="flowchart TD" onRenderError={onRenderError} />,
      );
      await waitFor(() =>
        expect(onRenderError).toHaveBeenCalledWith(
          "Couldn't read the diagram's layout: it has no parts.",
        ),
      );
      expect(screen.queryByTestId("carved")).toBeNull();
    });

    it("pans and zooms the carved canvas, opening on the whole diagram", async () => {
      extractLayoutMock.mockImplementation(() =>
        carvedLayout(
          Array.from({ length: 8 }, (_, index) => ({
            id: `n${index}`,
            title: `Part ${index}`,
            href: null,
          })),
        ),
      );
      const { container } = render(
        <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled />,
      );
      const zoomIn = screen.getByLabelText("Zoom in");
      await waitFor(() => expect(zoomIn).toBeEnabled());
      const canvas = container.querySelector(
        "[data-diagram-canvas]",
      ) as HTMLElement;
      expect(Number(canvas.dataset.width)).toBeGreaterThan(0);
      // The page opens on all of it (its frame is sized for that): no map.
      const map = container.querySelector("[data-shown]") as HTMLElement;
      await waitFor(() => expect(map.dataset.shown).toBe("false"));
      const opened = readout()?.textContent ?? "";
      expect(opened).toMatch(/^\d+%$/);
      expect(opened).not.toBe("100%");

      // 100%: its own size, on its first key; the map shows the whole.
      fireEvent.click(screen.getByRole("button", { name: /^100%/ }));
      await waitFor(() => expect(readout()).toHaveTextContent(/^100%$/));
      await waitFor(() => expect(map.dataset.shown).toBe("true"));
      // The zoom keys step along round stops.
      fireEvent.click(screen.getByLabelText("Zoom out"));
      await waitFor(() =>
        expect(readout()).toHaveTextContent(/^(25|33|50|67|80)%$/),
      );
      // Fit: the whole again.
      fireEvent.click(screen.getByRole("button", { name: /fit/i }));
      await waitFor(() => expect(readout()).toHaveTextContent(opened));
      await waitFor(() => expect(map.dataset.shown).toBe("false"));
    });

    it("offers full screen for the diagram read in the page", async () => {
      extractLayoutMock.mockImplementation(() =>
        carvedLayout(
          Array.from({ length: 12 }, (_, index) => ({
            id: `n${index}`,
            title: `Part ${index}`,
            href: null,
            x: index * 400,
          })),
        ),
      );
      const onExpand = vi.fn();
      const { container } = render(
        <MermaidChart
          chart="flowchart LR"
          zoomingEnabled={false}
          onExpand={onExpand}
        />,
      );
      const offer = await screen.findByRole("button", {
        name: "Explore the diagram full screen",
      });
      // The page shows the whole drawing across its width (no part left
      // out); Explore opens it full screen to read.
      const canvas = container.querySelector(
        "[data-diagram-canvas]",
      ) as HTMLElement;
      expect(canvas.querySelector("[data-ghost]")).toBeNull();
      expect(offer).toHaveTextContent("Pinch, pan, open files");
      fireEvent.click(offer);
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it("opens full screen on a pinch over the page's drawing, never zooming the page", async () => {
      extractLayoutMock.mockImplementation(() =>
        carvedLayout(
          Array.from({ length: 12 }, (_, index) => ({
            id: `n${index}`,
            title: `Part ${index}`,
            href: null,
            x: index * 400,
          })),
        ),
      );
      const onExpand = vi.fn();
      const { container } = render(
        <MermaidChart
          chart="flowchart LR"
          zoomingEnabled={false}
          onExpand={onExpand}
        />,
      );
      await screen.findByRole("button", {
        name: "Explore the diagram full screen",
      });
      const layer = container.querySelector(
        "[data-diagram-viewer]",
      ) as HTMLElement;
      // One finger scrolls the page; a pinch is never the page's.
      expect(layer).toHaveClass("touch-pan-x", "touch-pan-y");
      expect(layer).not.toHaveClass("touch-pinch-zoom");
      // Sent until the viewer's listeners are on, as in the wheel test above.
      await waitFor(() => {
        const gesture = new Event("gesturestart", { cancelable: true });
        layer.dispatchEvent(gesture);
        expect(gesture.defaultPrevented).toBe(true);
      });

      const area = layer.querySelector("button[aria-hidden]") as HTMLElement;
      fireEvent.pointerDown(area, {
        pointerId: 1,
        pointerType: "touch",
        clientX: 100,
        clientY: 100,
      });
      expect(onExpand).not.toHaveBeenCalled();
      fireEvent.pointerDown(area, {
        pointerId: 2,
        pointerType: "touch",
        clientX: 160,
        clientY: 100,
      });
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it("draws for the phone's room once the mouse is taken away", async () => {
      // Too wide to read across the page and taller than a phone's room.
      extractLayoutMock.mockImplementation(() => {
        const grid = carvedLayout(
          Array.from({ length: 30 }, (_, index) => ({
            id: `n${index}`,
            title: `Part ${index}`,
            href: null,
            x: (index % 5) * 500,
          })),
        );
        for (const [index, node] of grid.nodes.entries())
          node.y = Math.floor(index / 5) * 260;
        return grid;
      });
      const size = (container: HTMLElement) => {
        const canvas = container.querySelector<HTMLElement>(
          "[data-diagram-canvas]",
        );
        return canvas && [canvas.dataset.width, canvas.dataset.height];
      };
      const touch = render(
        <MermaidChart chart="flowchart LR" zoomingEnabled={false} />,
      );
      await waitFor(() => expect(size(touch.container)).toBeTruthy());
      const forTouch = size(touch.container);
      touch.unmount();

      const { container, rerender } = render(
        <MermaidChart chart="flowchart LR" zoomingEnabled />,
      );
      await waitFor(() => expect(size(container)).toBeTruthy());
      expect(size(container)).not.toEqual(forTouch);
      rerender(<MermaidChart chart="flowchart LR" zoomingEnabled={false} />);
      await waitFor(() => expect(size(container)).toEqual(forTouch));
    });

    it("offers full screen from the viewer's keys with a mouse", async () => {
      const onExpand = vi.fn();
      render(
        <MermaidChart
          chart="flowchart TD\nA-->B"
          zoomingEnabled
          onExpand={onExpand}
        />,
      );
      const key = screen.getByRole("button", { name: "Full screen" });
      await waitFor(() => expect(key).toBeEnabled());
      expect(
        screen.queryByRole("button", {
          name: "Explore the diagram full screen",
        }),
      ).toBeNull();
      fireEvent.click(key);
      expect(onExpand).toHaveBeenCalledTimes(1);
    });
  });
});

/** A layout as extractLayout() reads it: parts in a column, each linked. */
function carvedLayout(
  nodes: Array<{
    id: string;
    title: string;
    href: string | null;
    x?: number;
  }> = [
    {
      id: "api",
      title: "API",
      href: "https://github.com/acme/demo/blob/main/api.ts",
    },
    {
      id: "db",
      title: "Database",
      href: "https://github.com/acme/demo/blob/main/db.ts",
    },
  ],
) {
  return {
    viewBox: { x: 0, y: 0, w: 1000, h: 1000 },
    groups: [],
    nodes: nodes.map((node, index) => ({
      id: node.id,
      title: node.title,
      detail: null,
      file: null,
      href: node.href,
      tone: "toneNeutral" as const,
      shape: "rect" as const,
      x: node.x ?? 100,
      y: node.x === undefined ? 100 + index * 300 : 100,
      w: 120,
      h: 50,
    })),
    edges: [],
    labels: [],
  };
}
