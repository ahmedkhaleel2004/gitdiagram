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
import {
  getDefaultDiagramScale,
  getPinchScaleFactor,
  getReadableScale,
  getZoomLimits,
  getWheelZoomScaleFactor,
  isLikelyTrackpadGesture,
  normalizeWheelDelta,
} from "~/components/mermaid-diagram-helpers";

const { initializeMock, renderMock, resizeObserverObserveMock } = vi.hoisted(
  () => ({
    initializeMock: vi.fn(),
    renderMock: vi.fn().mockResolvedValue({
      svg: "<svg viewBox='0 0 100 100'><rect width='100' height='100' /></svg>",
    }),
    resizeObserverObserveMock: vi.fn(),
  }),
);

vi.mock("mermaid", () => ({
  default: {
    initialize: initializeMock,
    render: renderMock,
  },
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));

describe("MermaidChart", () => {
  afterEach(() => {
    cleanup();
  });

  beforeAll(() => {
    class ResizeObserverMock {
      disconnect = vi.fn();
      observe = resizeObserverObserveMock;
      unobserve = vi.fn();
    }

    vi.stubGlobal("ResizeObserver", ResizeObserverMock);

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
    initializeMock.mockClear();
    renderMock.mockClear();
    resizeObserverObserveMock.mockClear();
  });

  it("renders chart container", () => {
    const { container } = render(
      <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled={false} />,
    );

    expect(container.querySelector(".mermaid")).toBeInTheDocument();
    expect(
      screen.queryByText(/Mermaid render failed:/),
    ).not.toBeInTheDocument();
  });

  it("uses pure SVG labels so sanitization does not strip node text", async () => {
    render(<MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled={false} />);

    await waitFor(() => {
      expect(initializeMock).toHaveBeenCalledWith(
        expect.objectContaining({ htmlLabels: false }),
      );
    });
  });

  it("only gives clickable diagram nodes hover feedback", async () => {
    render(<MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled={false} />);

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
      <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled={false} />,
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
      <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled={false} />,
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

    render(<MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled={false} />);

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

    render(<MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled={false} />);

    expect(
      await screen.findByText("Mermaid render failed: ELK failed"),
    ).toBeInTheDocument();
    expect(serializationPatchWasActive).toBe(true);
    expect("toJSON" in Element.prototype).toBe(false);
    consoleError.mockRestore();
  });

  it("shows custom controls when interactive mode is enabled", async () => {
    const { container } = render(
      <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled />,
    );

    await waitFor(() => {
      expect(screen.getByText("100%")).toBeInTheDocument();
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
    expect(container.querySelector(".touch-none")).toBeInTheDocument();
  });

  it("does not recompile the chart when interactive zoom is toggled", async () => {
    const onRenderComplete = vi.fn();
    const { rerender } = render(
      <MermaidChart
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

  it("pans the diagram after zooming in", async () => {
    const { container } = render(
      <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled />,
    );

    await waitFor(() => {
      expect(screen.getByText("100%")).toBeInTheDocument();
    });

    const mermaid = container.querySelector(".mermaid");
    expect(mermaid).toBeInstanceOf(HTMLDivElement);
    const zoomInButton = screen.getByLabelText("Zoom in");

    await waitFor(() => {
      expect(zoomInButton).toBeEnabled();
    });

    fireEvent.click(zoomInButton);

    await waitFor(() => {
      expect(screen.getByText("150%")).toBeInTheDocument();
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

  it("zooms the diagram with the toolbar controls", async () => {
    render(<MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled />);

    await waitFor(() => {
      expect(screen.getByText("100%")).toBeInTheDocument();
    });
    const zoomInButton = screen.getByLabelText("Zoom in");

    await waitFor(() => {
      expect(zoomInButton).toBeEnabled();
    });

    fireEvent.click(zoomInButton);

    await waitFor(() => {
      expect(screen.getByText("150%")).toBeInTheDocument();
    });
  });

  it("opens a large diagram readable instead of shrinking it whole", async () => {
    // 4000 wide in a 1000 x 600 viewer: fitting it whole would draw its 16px
    // labels at under 4px. It opens at 12px text, top and centre, instead.
    renderMock.mockResolvedValueOnce({
      svg: "<svg viewBox='0 0 4000 1000'><rect width='4000' height='1000' /></svg>",
    });
    const { container } = render(
      <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled />,
    );
    const fitScale = (1000 - 48) / 4000;
    const readable = Math.round((0.75 / fitScale) * 100);

    await waitFor(() => {
      expect(screen.getByText(`${readable}%`)).toBeInTheDocument();
    });
    const mermaid = container.querySelector(".mermaid") as HTMLDivElement;
    expect(mermaid.style.transform).toContain("scale(0.75)");
    expect(mermaid.style.transform).toContain("-1000px, 64px");

    fireEvent.click(screen.getByRole("button", { name: /fit/i }));
    await waitFor(() => {
      expect(screen.getByText("100%")).toBeInTheDocument();
    });
  });

  it("resets back to fit when the fit button is pressed", async () => {
    const { container } = render(
      <MermaidChart chart="flowchart TD\nA-->B" zoomingEnabled />,
    );

    await waitFor(() => {
      expect(screen.getByText("100%")).toBeInTheDocument();
    });

    const zoomInButton = screen.getByLabelText("Zoom in");

    await waitFor(() => {
      expect(zoomInButton).toBeEnabled();
    });

    fireEvent.click(zoomInButton);

    await waitFor(() => {
      expect(screen.getByText("150%")).toBeInTheDocument();
    });

    const fitButton = screen.getByRole("button", { name: /fit/i });

    await waitFor(() => {
      expect(fitButton).toBeEnabled();
    });

    fireEvent.click(fitButton);

    await waitFor(() => {
      expect(screen.getByText("100%")).toBeInTheDocument();
    });

    const mermaid = container.querySelector(".mermaid");
    expect(mermaid).toBeInstanceOf(HTMLDivElement);
    expect((mermaid as HTMLDivElement).style.transform).not.toContain(
      "translate3d(0px, 0px, 0)",
    );
  });
});
