import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CarvedLayout } from "~/features/diagram/carved-layout";

import { CarvedDiagram, useTextMeasure } from "./carved-diagram";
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

describe("the lamp", () => {
  const queries = { mouse: true, reduced: false };
  const slab = document.createElement("div");
  const glow = document.createElement("div");
  const box = (left: number, top: number, width: number, height: number) =>
    new DOMRect(left, top, width, height);
  const lamp = { current: slab };
  const glowRef = { current: glow };

  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(queries, { mouse: true, reduced: false });
    glow.removeAttribute("style");
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduced-motion")
        ? queries.reduced
        : queries.mouse,
    }));
    slab.getBoundingClientRect = () => box(0, 0, 1000, 800);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const draw = () => {
    const { container } = render(
      <CarvedDiagram
        geometry={geometry}
        rise={false}
        lamp={lamp}
        glow={glowRef}
      />,
    );
    return [...container.querySelectorAll<HTMLElement>("[data-depth] > i")];
  };
  const lightOf = (key: HTMLElement) =>
    ["--lx", "--ly"].map((name) => key.style.getPropertyValue(name));
  /** The light at the lamp's own spot, for a key at the plane's corner. */
  const trueLight = (x: number, y: number) => {
    const length = Math.hypot(x * 1000, y * 800);
    const ux = (-x * 1000) / length;
    const uy = Math.max((-y * 800) / length, 0.35);
    const m = Math.hypot(ux, uy);
    return [(ux / m) * 1.1, (uy / m) * 1.1] as const;
  };

  it("lights each key and only the glowing surface, never the slab around them", () => {
    const keys = draw();
    const light = trueLight(0.25, -0.4).map((each) => each.toFixed(3));
    expect(keys.length).toBeGreaterThan(1);
    for (const key of keys) expect(lightOf(key)).toEqual(light);
    expect(glow.style.getPropertyValue("--e6-lamp-x")).toBe("25.0%");
    expect(slab.getAttribute("style")).toBeNull();
  });

  it("eases after the mouse and stops, writing only what changed", () => {
    const [key] = draw();
    const write = vi.spyOn(key!.style, "setProperty");
    const glows = vi.spyOn(glow.style, "setProperty");
    fireEvent.pointerMove(window, {
      pointerType: "mouse",
      clientX: 300,
      clientY: 120,
    });
    let frames = 0;
    while (vi.getTimerCount() && frames < 500) {
      vi.advanceTimersToNextFrame();
      frames++;
    }
    expect(frames).toBeGreaterThan(20);
    expect(frames).toBeLessThan(500);
    let [x, y] = [0.25, -0.4];
    for (let i = 0; i < frames; i++) {
      x += (0.3 - x) * 0.08;
      y += (120 / 800 - 0.55 - y) * 0.08;
    }
    expect(lightOf(key!)).toEqual(
      trueLight(x, y).map((each) => each.toFixed(3)),
    );
    // Never the same value twice running.
    for (const calls of [write.mock.calls, glows.mock.calls]) {
      expect(calls.length).toBeGreaterThan(2);
      const lines = calls.map(([name, value]) => `${name} ${value}`);
      const steps = calls === glows.mock.calls ? 1 : 2;
      for (let i = steps; i < lines.length; i += steps)
        expect(lines.slice(i, i + steps)).not.toEqual(
          lines.slice(i - steps, i),
        );
    }
  });

  it.each([
    ["a touch screen", { mouse: false, reduced: false }],
    ["reduced motion", { mouse: true, reduced: true }],
  ])("stays put with %s", (_, given) => {
    Object.assign(queries, given);
    const keys = draw();
    fireEvent.pointerMove(window, { pointerType: "mouse", clientX: 300 });
    vi.advanceTimersByTime(500);
    for (const key of keys) expect(lightOf(key)).toEqual(["", ""]);
    expect(glow.getAttribute("style")).toBeNull();
  });
});

describe("useTextMeasure", () => {
  it("lets a layout be carved once the fonts are in", async () => {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { load: async () => [], ready: Promise.resolve() },
    });
    function Diagram() {
      const measure = useTextMeasure();
      if (!measure) return null;
      const carved = carveLayout(layout, { scale: 0.5, measure });
      return <CarvedDiagram geometry={carved} rise={false} />;
    }
    render(<Diagram />);
    expect(
      await screen.findByRole("link", { name: "App, open app.py on GitHub" }),
    ).toBeInTheDocument();
  });
});
