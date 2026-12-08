import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { BrowseDiagramPreview } from "~/components/browse-diagram-preview";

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
});
