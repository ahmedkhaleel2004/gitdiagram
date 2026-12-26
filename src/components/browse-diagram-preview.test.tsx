import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  carveLayout: vi.fn((_layout: unknown) => ({
    bounds: { x0: 0, y0: 0, x1: 80, y1: 40 },
    nodes: [],
    groups: [],
    edges: [],
  })),
  computeCarvedLayout: vi.fn(),
  loadDiagramEngine: vi.fn(),
  keepLayout: vi.fn(),
  readLayout: vi.fn((_chart: string): unknown => null),
}));

vi.mock("~/components/e6/carved-diagram", () => {
  const measure = (text: string) => text.length * 7;
  return {
    CarvedDiagram: () => <div data-testid="carved-diagram" />,
    getSharedTextMeasure: async () => measure,
    readySharedTextMeasure: () => measure,
  };
});

vi.mock("~/components/e6/carved-geometry", () => ({
  carveLayout: mocks.carveLayout,
}));

vi.mock("~/features/diagram/compute-layout", () => ({
  computeCarvedLayout: mocks.computeCarvedLayout,
}));

vi.mock("~/components/generation/load-diagram-renderer", () => ({
  loadDiagramEngine: mocks.loadDiagramEngine,
}));

vi.mock("~/features/diagram/layout-cache", () => ({
  keepLayout: mocks.keepLayout,
  readLayout: mocks.readLayout,
}));

import { BrowseDiagramPreview } from "~/components/browse-diagram-preview";

let charts = 0;
/** A diagram no other test has carved (carvings are kept for the visit). */
function freshChart() {
  charts += 1;
  return [
    "flowchart TD",
    `  api${charts}["API"]`,
    '  db[("Database")]',
    `  api${charts} --> db`,
  ].join("\n");
}

function storedLayout(chart: string) {
  const api = /api\d+/.exec(chart)![0];
  return {
    viewBox: { x: 0, y: 0, w: 400, h: 300 },
    groups: [],
    nodes: [
      {
        id: api,
        title: "API",
        detail: null,
        file: null,
        href: null,
        tone: "toneBlue",
        shape: "rect",
        x: 10,
        y: 10,
        w: 100,
        h: 40,
      },
      {
        id: "db",
        title: "Database",
        detail: null,
        file: null,
        href: null,
        tone: "toneNeutral",
        shape: "database",
        x: 10,
        y: 200,
        w: 100,
        h: 40,
      },
    ],
    edges: [{ id: "L0", from: api, to: "db", d: "M60,50L60,200" }],
    labels: [],
  };
}

describe("BrowseDiagramPreview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it("stays out of sight, at its full size, until its diagram is carved", () => {
    render(
      <BrowseDiagramPreview
        diagram={null}
        repoLabel="google-deepmind/funsearch"
        status="loading"
      />,
    );

    const card = screen.getByTestId("mermaid-preview");
    expect(card).not.toHaveAttribute("data-ready");
    expect(card.querySelector<HTMLElement>("[style]")?.style.height).toBe(
      "290px",
    );
  });

  it("shows the card, waiting, when its diagram takes more than a moment", () => {
    vi.useFakeTimers();
    try {
      render(
        <BrowseDiagramPreview
          diagram={null}
          repoLabel="google-deepmind/funsearch"
          status="loading"
        />,
      );
      const card = screen.getByTestId("mermaid-preview");
      expect(card).not.toHaveAttribute("data-waiting");
      act(() => {
        vi.advanceTimersByTime(140);
      });
      expect(card).toHaveAttribute("data-waiting");
      expect(card).not.toHaveAttribute("data-ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a card that says so when its diagram cannot be had", () => {
    vi.useFakeTimers();
    try {
      render(
        <BrowseDiagramPreview
          diagram={null}
          repoLabel="google-deepmind/funsearch"
          status="error"
        />,
      );
      const card = screen.getByTestId("mermaid-preview");
      // Shown at once (no wait), with words instead of a diagram.
      expect(card).toHaveAttribute("data-unavailable");
      expect(card).toHaveTextContent("No preview of this diagram right now.");
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(card).not.toHaveAttribute("data-waiting");
      expect(card).not.toHaveAttribute("data-ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the diagram's shape in a narrower card", () => {
    render(
      <BrowseDiagramPreview
        diagram={null}
        repoLabel="google-deepmind/funsearch"
        status="error"
        width={380}
      />,
    );
    expect(
      screen
        .getByTestId("mermaid-preview")
        .querySelector<HTMLElement>("[style]")?.style.height,
    ).toBe("238px");
  });

  it("draws a stored layout in the render it opens with, without Mermaid", () => {
    const chart = freshChart();
    render(
      <BrowseDiagramPreview
        diagram={{ chart, layout: storedLayout(chart) }}
        repoLabel="acme/demo"
        status="ready"
      />,
    );

    expect(screen.getByTestId("mermaid-preview")).toHaveAttribute("data-ready");
    expect(screen.getByTestId("carved-diagram")).toBeInTheDocument();
    expect(mocks.loadDiagramEngine).not.toHaveBeenCalled();
    expect(mocks.computeCarvedLayout).not.toHaveBeenCalled();
    // Checked before drawn: the layout carved is the checked copy.
    expect(mocks.carveLayout).toHaveBeenCalledOnce();
    expect(mocks.carveLayout.mock.calls[0]![0]).toMatchObject({
      nodes: [{ title: "API" }, { id: "db" }],
    });
  });

  it("draws a layout kept in this browser before asking for anything", () => {
    const chart = freshChart();
    mocks.readLayout.mockReturnValueOnce(storedLayout(chart));
    render(
      <BrowseDiagramPreview
        diagram={{ chart }}
        repoLabel="acme/demo"
        status="ready"
      />,
    );
    expect(screen.getByTestId("mermaid-preview")).toHaveAttribute("data-ready");
    expect(mocks.loadDiagramEngine).not.toHaveBeenCalled();
    expect(mocks.computeCarvedLayout).not.toHaveBeenCalled();
  });

  it("never draws a stored layout of other parts: it lays the diagram out here and says why", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const chart = freshChart();
    const other = storedLayout(chart);
    other.nodes[0]!.id = "intruder";
    other.edges[0]!.from = "intruder";
    mocks.computeCarvedLayout.mockResolvedValueOnce({
      layout: storedLayout(chart),
      inLayoutFont: true,
    });

    render(
      <BrowseDiagramPreview
        diagram={{ chart, layout: other }}
        repoLabel="acme/demo"
        status="ready"
      />,
    );

    expect(screen.getByTestId("mermaid-preview")).not.toHaveAttribute(
      "data-ready",
    );
    await waitFor(() =>
      expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
        "data-ready",
      ),
    );
    expect(mocks.loadDiagramEngine).toHaveBeenCalledOnce();
    expect(mocks.computeCarvedLayout).toHaveBeenCalledWith(chart);
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("stored layout can't be drawn"),
    );
    info.mockRestore();
  });

  it("lays a diagram with no stored layout out here and keeps it for the next time", async () => {
    const chart = freshChart();
    const layout = storedLayout(chart);
    mocks.computeCarvedLayout.mockResolvedValueOnce({
      layout,
      inLayoutFont: true,
    });

    render(
      <BrowseDiagramPreview
        diagram={{ chart }}
        repoLabel="acme/demo"
        status="ready"
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
        "data-ready",
      ),
    );
    expect(mocks.keepLayout).toHaveBeenCalledWith(chart, layout);
  });

  it("never keeps a layout measured in the device's fonts", async () => {
    const chart = freshChart();
    mocks.computeCarvedLayout.mockResolvedValueOnce({
      layout: storedLayout(chart),
      inLayoutFont: false,
    });
    render(
      <BrowseDiagramPreview
        diagram={{ chart }}
        repoLabel="acme/demo"
        status="ready"
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
        "data-ready",
      ),
    );
    expect(mocks.keepLayout).not.toHaveBeenCalled();
  });

  it("logs a diagram that can't be laid out and says so on its card", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const chart = freshChart();
    mocks.computeCarvedLayout.mockRejectedValueOnce(new Error("bad source"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <BrowseDiagramPreview
          diagram={{ chart }}
          repoLabel="acme/demo"
          status="ready"
        />,
      );
      await waitFor(() =>
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining("acme/demo can't be drawn"),
          expect.any(Error),
        ),
      );
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      const card = screen.getByTestId("mermaid-preview");
      expect(card).not.toHaveAttribute("data-ready");
      expect(card).not.toHaveAttribute("data-waiting");
      expect(card).toHaveAttribute("data-unavailable");
    } finally {
      vi.useRealTimers();
      error.mockRestore();
    }
  });
});
