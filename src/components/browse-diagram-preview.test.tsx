import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const previewMocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  mermaidRender: vi.fn(async () => ({ svg: "<svg><g></g></svg>" })),
  extractLayout: vi.fn(() => ({
    nodes: [
      {
        id: "a",
        label: "a",
        x: 0,
        y: 0,
        width: 80,
        height: 40,
        color: null,
        groupId: null,
      },
    ],
    groups: [],
    edges: [],
    bounds: { x0: 0, y0: 0, x1: 80, y1: 40 },
  })),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: previewMocks.initialize,
    render: previewMocks.mermaidRender,
  },
}));

vi.mock("dompurify", () => ({
  default: {
    sanitize: (svg: string) => svg,
  },
}));

vi.mock("~/features/diagram/extract-layout", () => ({
  extractLayout: previewMocks.extractLayout,
}));

vi.mock("~/components/e6/carved-diagram", () => ({
  CarvedDiagram: () => <div data-testid="carved-diagram" />,
  getSharedTextMeasure: async () => (text: string) => text.length * 7,
}));

vi.mock("~/components/e6/carved-geometry", () => ({
  carveLayout: () => ({
    bounds: { x0: 0, y0: 0, x1: 80, y1: 40 },
    nodes: [],
    groups: [],
    edges: [],
  }),
}));

import { BrowseDiagramPreview } from "~/components/browse-diagram-preview";
import { buildMermaidConfig } from "~/features/diagram/mermaid-config";

describe("BrowseDiagramPreview", () => {
  afterEach(cleanup);

  it("stays out of sight, at its full size, until its diagram is carved", () => {
    render(
      <BrowseDiagramPreview
        chart={null}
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
          chart={null}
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

  it("never shows a card whose diagram cannot be had", () => {
    vi.useFakeTimers();
    try {
      render(
        <BrowseDiagramPreview
          chart={null}
          repoLabel="google-deepmind/funsearch"
          status="error"
        />,
      );
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      const card = screen.getByTestId("mermaid-preview");
      expect(card).not.toHaveAttribute("data-waiting");
      expect(card).not.toHaveAttribute("data-ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the diagram's shape in a narrower card", () => {
    render(
      <BrowseDiagramPreview
        chart={null}
        repoLabel="google-deepmind/funsearch"
        status="error"
        width={360}
      />,
    );

    const card = screen.getByTestId("mermaid-preview");
    expect(card).not.toHaveAttribute("data-ready");
    expect(card.querySelector<HTMLElement>("[style]")?.style.height).toBe(
      "225px",
    );
  });

  it("re-initializes Mermaid with preview config on every carve even after another caller mutates it", async () => {
    previewMocks.initialize.mockClear();
    const expectedConfig = buildMermaidConfig({ isDark: false });

    const { rerender } = render(
      <BrowseDiagramPreview
        chart={'flowchart TD\n  a["One"] --> b["Two"]'}
        repoLabel="acme/first"
        status="ready"
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
        "data-ready",
        "true",
      ),
    );
    expect(previewMocks.initialize).toHaveBeenCalledTimes(1);
    expect(previewMocks.initialize).toHaveBeenLastCalledWith(expectedConfig);

    // Simulate the repo viewer changing Mermaid's shared config (e.g. merged edges / dark).
    previewMocks.initialize(buildMermaidConfig({ isDark: true }));

    rerender(
      <BrowseDiagramPreview
        chart={'flowchart TD\n  c["Three"] --> d["Four"]'}
        repoLabel="acme/second"
        status="ready"
      />,
    );

    await waitFor(() =>
      expect(previewMocks.initialize).toHaveBeenCalledTimes(3),
    );
    expect(previewMocks.initialize).toHaveBeenLastCalledWith(expectedConfig);
  });
});
