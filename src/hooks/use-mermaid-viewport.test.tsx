import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PointerEvent as ReactPointerEvent } from "react";

import type { CarvedGeometry } from "~/components/e6/carved-geometry";
import { CANVAS_PAD, CarvedCanvas } from "~/components/mermaid-diagram-carved";
import { useMermaidViewport } from "~/hooks/use-mermaid-viewport";

// The viewer's own canvas, without the parts drawn on it.
vi.mock("~/components/e6/carved-diagram", () => ({
  CarvedDiagram: () => null,
}));

/** The element the viewer moves, holding a carved canvas of this size. */
function drawCanvas(width: number, height: number) {
  const geometry: CarvedGeometry = {
    scale: 1,
    tiles: [],
    pockets: [],
    grooves: [],
    labels: [],
    bounds: {
      x0: 0,
      y0: 0,
      x1: width - CANVAS_PAD * 2,
      y1: height - CANVAS_PAD * 2,
    },
  };
  const diagram = document.createElement("div");
  render(<CarvedCanvas geometry={geometry} rise={false} />, {
    container: diagram,
  });
  const canvas = diagram.querySelector<HTMLElement>("[data-diagram-canvas]")!;
  expect(canvas.dataset).toMatchObject({
    width: String(width),
    height: String(height),
  });
  return { diagram, canvas };
}

const CONTAINER_BOUNDS = {
  bottom: 600,
  height: 600,
  left: 0,
  right: 1000,
  top: 0,
  width: 1000,
  x: 0,
  y: 0,
  toJSON: () => ({}),
} as DOMRect;

function createTouchPointerEvent({
  clientX,
  clientY,
  pointerId,
}: {
  clientX: number;
  clientY: number;
  pointerId: number;
}) {
  const target = document.createElement("div");
  const currentTarget = document.createElement("div");
  currentTarget.setPointerCapture = vi.fn();
  currentTarget.hasPointerCapture = vi.fn().mockReturnValue(false);
  currentTarget.releasePointerCapture = vi.fn();

  return {
    button: 0,
    clientX,
    clientY,
    currentTarget,
    pointerId,
    pointerType: "touch",
    preventDefault: vi.fn(),
    target,
  } as unknown as ReactPointerEvent<HTMLDivElement>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setupInteractiveViewport(
  bounds = CONTAINER_BOUNDS,
  { width = 100, height = 100, openWhole = false } = {},
) {
  const { rerender, result } = renderHook(
    ({ renderVersion }: { renderVersion: number }) =>
      useMermaidViewport({
        fitPadding: 24,
        fitToContainer: false,
        renderVersion,
        zoomingEnabled: true,
        openWhole,
      }),
    { initialProps: { renderVersion: 0 } },
  );

  const containerElement = document.createElement("div");
  containerElement.getBoundingClientRect = () => CONTAINER_BOUNDS;
  const { diagram: diagramElement } = drawCanvas(width, height);

  result.current.containerRef.current = containerElement;
  result.current.diagramRef.current = diagramElement;
  const layer = document.createElement("div");
  layer.getBoundingClientRect = () => bounds;
  result.current.interactionLayerRef.current = layer;

  act(() => {
    rerender({ renderVersion: 1 });
  });
  expect(result.current.isPanZoomReady).toBe(true);

  return { result, layer, diagramElement };
}

describe("useMermaidViewport", () => {
  it("keeps panning with the remaining finger after a pinch ends", () => {
    const { result } = setupInteractiveViewport();

    act(() => {
      result.current.handlePointerDown(
        createTouchPointerEvent({ clientX: 100, clientY: 100, pointerId: 1 }),
      );
      result.current.handlePointerDown(
        createTouchPointerEvent({ clientX: 200, clientY: 200, pointerId: 2 }),
      );
      result.current.handlePointerUp(
        createTouchPointerEvent({ clientX: 200, clientY: 200, pointerId: 2 }),
      );
    });

    const moveEvent = createTouchPointerEvent({
      clientX: 130,
      clientY: 120,
      pointerId: 1,
    });
    act(() => {
      result.current.handlePointerMove(moveEvent);
    });

    expect(moveEvent.preventDefault).toHaveBeenCalled();
  });

  it("uses the reading width for tall maps instead of squeezing labels into the viewport height", () => {
    const { rerender, result } = renderHook(
      ({ renderVersion }) =>
        useMermaidViewport({
          fitPadding: 0,
          fitToContainer: false,
          renderVersion,
          zoomingEnabled: false,
        }),
      { initialProps: { renderVersion: 0 } },
    );
    const container = document.createElement("div");
    container.getBoundingClientRect = () => CONTAINER_BOUNDS;
    const { diagram, canvas } = drawCanvas(1600, 2240);
    result.current.containerRef.current = container;
    result.current.interactionLayerRef.current = container;
    result.current.diagramRef.current = diagram;
    act(() => {
      rerender({ renderVersion: 1 });
    });
    expect(diagram.style.width).toBe("1000px");
    expect(diagram.style.height).toBe("1400px");
    expect(canvas.style.transform).toBe("scale(0.625)");
    expect(diagram.style.transform).toBe("");
  });
});

function readView(element: HTMLDivElement) {
  const match =
    /translate(?:3d)?\((.*?)px, (.*?)px(?:, 0(?:px)?)?\) scale\((.*?)\)/.exec(
      element.style.transform,
    )!;
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) };
}

function controlFrames() {
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
  return (time: number) =>
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(time));
    });
}

describe("viewport geometry and motion", () => {
  it("fits the actual inner canvas, excluding outer padding", () => {
    const { diagramElement } = setupInteractiveViewport(
      {
        ...CONTAINER_BOUNDS,
        left: 20,
        top: 20,
        width: 800,
        height: 500,
      },
      { width: 4000, height: 2000, openWhole: true },
    );
    const view = readView(diagramElement);
    // 752 of 4000 wide, centred in the 500 tall viewer.
    expect(view.scale).toBeCloseTo(0.188);
    expect(view.x).toBeCloseTo(24);
    expect(view.y).toBeCloseTo(62);
  });
  it("never opens a small diagram past its own size", () => {
    const { result, diagramElement } = setupInteractiveViewport();
    expect(readView(diagramElement).scale).toBe(1);
    expect(result.current.zoom.label).toBe("100%");
  });
  it("interrupts a button animation at its displayed position when grabbed", () => {
    const frame = controlFrames();
    const { result, diagramElement } = setupInteractiveViewport(
      CONTAINER_BOUNDS,
      { width: 2000, height: 2000 },
    );
    act(() => result.current.stepZoom(1));
    frame(0);
    frame(80);
    const midway = readView(diagramElement);
    expect(midway.scale).toBeGreaterThan(1);
    expect(midway.scale).toBeLessThan(1.25);
    act(() =>
      result.current.handlePointerDown(
        createTouchPointerEvent({ pointerId: 1, clientX: 300, clientY: 200 }),
      ),
    );
    frame(200);
    expect(readView(diagramElement)).toEqual(midway);
    act(() =>
      result.current.handlePointerMove(
        createTouchPointerEvent({ pointerId: 1, clientX: 320, clientY: 230 }),
      ),
    );
    frame(220);
    const after = readView(diagramElement);
    expect(after.scale).toBe(midway.scale);
    expect(after.x - midway.x).toBeCloseTo(20);
    expect(after.y - midway.y).toBeCloseTo(30);
  });
  it("draws the drawing flat (sharp) once it stops, a layer only while it moves", () => {
    vi.useFakeTimers();
    try {
      const frame = controlFrames();
      const { result, diagramElement } = setupInteractiveViewport(
        CONTAINER_BOUNDS,
        { width: 2000, height: 2000 },
      );
      expect(diagramElement.style.transform).not.toContain("translate3d");
      act(() =>
        result.current.handlePointerDown(
          createTouchPointerEvent({ pointerId: 1, clientX: 300, clientY: 200 }),
        ),
      );
      act(() =>
        result.current.handlePointerMove(
          createTouchPointerEvent({ pointerId: 1, clientX: 340, clientY: 230 }),
        ),
      );
      frame(16);
      expect(diagramElement.style.transform).toContain("translate3d");
      // A finger held still keeps the layer.
      act(() => vi.advanceTimersByTime(500));
      expect(diagramElement.style.transform).toContain("translate3d");
      const moved = readView(diagramElement);
      act(() =>
        result.current.handlePointerUp(
          createTouchPointerEvent({ pointerId: 1, clientX: 340, clientY: 230 }),
        ),
      );
      frame(32);
      frame(400);
      act(() => vi.advanceTimersByTime(500));
      expect(diagramElement.style.transform).not.toContain("translate3d");
      expect(readView(diagramElement)).toEqual(moved);
    } finally {
      vi.useRealTimers();
    }
  });
  it("applies toolbar changes immediately with reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { result, diagramElement } = setupInteractiveViewport();
    act(() => result.current.stepZoom(1));
    expect(readView(diagramElement).scale).toBeCloseTo(1.25);
    expect(result.current.zoom.label).toBe("125%");
    act(() => result.current.stepZoom(-1));
    act(() => result.current.stepZoom(-1));
    expect(result.current.zoom.label).toBe("80%");
    expect(result.current.zoom.canZoomOut).toBe(false);
  });
  it("preserves the content at the center while resizing a zoomed canvas", () => {
    let resize = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { result, layer, diagramElement } = setupInteractiveViewport();
    act(() => result.current.stepZoom(1));
    act(() => result.current.stepZoom(1));
    const before = readView(diagramElement);
    layer.getBoundingClientRect = () => ({
      ...CONTAINER_BOUNDS,
      width: 600,
      height: 400,
    });
    act(() => resize());
    const after = readView(diagramElement);
    expect(after.scale).toBe(before.scale);
    expect((300 - after.x) / after.scale).toBeCloseTo(
      (500 - before.x) / before.scale,
    );
    expect((200 - after.y) / after.scale).toBeCloseTo(
      (300 - before.y) / before.scale,
    );
  });
});
