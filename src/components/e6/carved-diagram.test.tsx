import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { CarvedLayout } from "~/features/diagram/carved-layout";

import { CarvedDiagram, useCarvedGeometry } from "./carved-diagram";
import { carveLayout } from "./carved-geometry";

const layout: CarvedLayout = {
  viewBox: { x: 0, y: 0, w: 400, h: 300 },
  groups: [],
  nodes: [
    {
      id: "node_app",
      title: "App",
      detail: null,
      file: "app.py",
      href: "https://github.com/o/r/blob/main/app.py",
      tone: "toneBlue",
      shape: "rect",
      x: 0,
      y: 0,
      w: 100,
      h: 60,
    },
    {
      id: "node_docs",
      title: "Docs",
      detail: null,
      file: null,
      href: "https://github.com/o/r/blob/main/README",
      tone: "toneMint",
      shape: "rect",
      x: 0,
      y: 200,
      w: 100,
      h: 60,
    },
    {
      id: "node_user",
      title: "User",
      detail: "external",
      file: null,
      href: null,
      tone: "toneNeutral",
      shape: "circle",
      x: 250,
      y: 0,
      w: 60,
      h: 60,
    },
  ],
  edges: [
    {
      id: "L_node_app_node_docs_0",
      from: "node_app",
      to: "node_docs",
      d: "M50,60L50,200",
    },
  ],
  labels: [
    {
      id: "L_node_app_node_docs_0",
      text: "documents",
      x: 30,
      y: 120,
      w: 40,
      h: 20,
    },
  ],
};

const geometry = carveLayout(layout, {
  scale: 1,
  measure: (text) => text.length * 7,
});

afterEach(cleanup);

describe("CarvedDiagram", () => {
  it("makes each part with a file a link to it, named plainly", () => {
    render(<CarvedDiagram geometry={geometry} rise={false} />);
    const app = screen.getByRole("link", {
      name: "App, open app.py on GitHub",
    });
    expect(app).toHaveAttribute(
      "href",
      "https://github.com/o/r/blob/main/app.py",
    );
    expect(app).toHaveAttribute("target", "_blank");
    // No file name to show: the label still never says "null".
    expect(
      screen.getByRole("link", { name: "Docs, open on GitHub" }),
    ).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("null");
    // A part with no link is not a link.
    expect(screen.queryByRole("link", { name: /User/ })).toBeNull();
  });

  it("lights a part's channels and their labels while it is pointed at", () => {
    const { container } = render(
      <CarvedDiagram geometry={geometry} rise={false} />,
    );
    const label = screen.getByText("documents");
    const app = screen.getByRole("link", { name: /App/ });
    fireEvent.pointerEnter(app);
    expect(label).toHaveAttribute("data-on", "true");
    expect(container.querySelector('path[data-on="true"]')).not.toBeNull();
    fireEvent.pointerLeave(app);
    expect(label).toHaveAttribute("data-on", "false");
  });

  it("does not light channels on touch pointer enter (pan/pinch stay static)", () => {
    const { container } = render(
      <CarvedDiagram geometry={geometry} rise={false} />,
    );
    const label = screen.getByText("documents");
    const app = screen.getByRole("link", { name: /App/ });
    fireEvent.pointerEnter(app, { pointerType: "touch" });
    expect(label).not.toHaveAttribute("data-on", "true");
    expect(container.querySelector('path[data-on="true"]')).toBeNull();
  });

  it("takes hidden parts out of view and out of the tab order", () => {
    render(
      <CarvedDiagram
        geometry={geometry}
        hidden={new Set(["node_app"])}
        rise={false}
      />,
    );
    const app = screen.getByText("App").closest("a")!;
    expect(app).toHaveAttribute("data-ghost", "true");
    expect(app).toHaveAttribute("tabindex", "-1");
    expect(app).toHaveAttribute("aria-hidden", "true");
  });
});

describe("useCarvedGeometry", () => {
  it("carves the layout once the fonts are in", async () => {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { load: async () => [], ready: Promise.resolve() },
    });
    function Diagram() {
      const carved = useCarvedGeometry(layout, 0.5);
      return carved ? <CarvedDiagram geometry={carved} rise={false} /> : null;
    }
    render(<Diagram />);
    expect(
      await screen.findByRole("link", { name: "App, open app.py on GitHub" }),
    ).toBeInTheDocument();
  });
});
