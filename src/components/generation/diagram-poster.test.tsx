import { render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { prepareFirstDrawing } from "~/features/diagram/first-drawing";
import {
  chart,
  layout,
  widthsFor,
} from "~/features/diagram/first-drawing.fixture";
import { DiagramPoster } from "./diagram-poster";
import { PosterDrawing } from "./diagram-poster-drawing";

const drawing = prepareFirstDrawing(
  { layout, text: widthsFor(layout) },
  chart,
).drawing!;

describe("DiagramPoster", () => {
  it("draws the phone's and the desk's carvings on the server, text escaped", () => {
    const hostile = {
      ...layout,
      nodes: layout.nodes.map((node, index) =>
        index ? node : { ...node, title: "<img src=x onerror=1>" },
      ),
    };
    const html = renderToStaticMarkup(
      <PosterDrawing
        drawing={
          prepareFirstDrawing(
            { layout: hostile, text: widthsFor(hostile) },
            chart,
          ).drawing!
        }
      />,
    );
    expect(html.match(/data-diagram-canvas/g)).toHaveLength(2);
    expect(html).toContain("API Server");
    expect(html).not.toContain("<img");
    // A picture: no pour layers, nothing to hydrate.
    expect(html).not.toMatch(/inlay/);
  });

  it("is an empty element in the browser, which keeps the server's drawing", () => {
    const { container } = render(<DiagramPoster drawing={drawing} />);
    const poster = container.querySelector("[data-diagram-poster]")!;
    expect(poster).toBeInTheDocument();
    expect(poster.childElementCount).toBe(0);
  });
});
