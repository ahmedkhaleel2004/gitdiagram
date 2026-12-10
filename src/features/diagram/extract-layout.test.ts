import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { extractLayout } from "./extract-layout";

// jsdom does no layout: each element's box comes from a data-box attribute,
// and the screen and the diagram share coordinates.
class Matrix {
  inverse() {
    return this;
  }
  multiply() {
    return this;
  }
}
class Point {
  constructor(
    public x = 0,
    public y = 0,
  ) {}
  matrixTransform() {
    return this;
  }
}

beforeAll(() => {
  vi.stubGlobal("DOMMatrix", Matrix);
  vi.stubGlobal("DOMPoint", Point);
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const [x = 0, y = 0, w = 0, h = 0] = (this.getAttribute("data-box") ?? "")
      .split(" ")
      .filter(Boolean)
      .map(Number);
    return {
      left: x,
      top: y,
      right: x + w,
      bottom: y + h,
      width: w,
      height: h,
    } as DOMRect;
  };
  (
    SVGElement.prototype as unknown as { getScreenCTM: () => Matrix }
  ).getScreenCTM = () => new Matrix();
});
afterAll(() => vi.unstubAllGlobals());

const row = (text: string) =>
  `<tspan class="text-outer-tspan row"><tspan class="text-inner-tspan">${text}</tspan></tspan>`;

function renderSvg() {
  document.body.innerHTML = `
    <svg viewBox="0 0 400 300" xmlns="http://www.w3.org/2000/svg">
      <g class="cluster" id="gitdiagram-x-group_core">
        <rect data-box="0 0 300 200"></rect>
        <g class="cluster-label"><text>${row("Core")}</text></g>
      </g>
      <a href="https://github.com/o/r/blob/main/src/app.py">
        <g class="node default clickable toneBlue" id="gitdiagram-x-flowchart-node_app-0">
          <rect data-box="20 30 120.04 60"></rect>
          <g class="label"><text>${row("Request handling and")}${row("routing")}${row("serves HTTP")}</text></g>
        </g>
      </a>
      <g class="node default toneAmber" id="gitdiagram-x-flowchart-node_db-1">
        <path data-box="200 120 80 70"></path>
        <g class="label"><text>${row("Store")}${row("[db.sql]")}</text></g>
      </g>
      <path class="flowchart-link edge-pattern-dotted" data-id="L_node_app_node_db_0"
        d="M80,90L80,100Q80,107 87,107L240,107L240,120"></path>
      <g class="edgeLabel" data-box="140 98 50 18"><g class="label" data-id="L_node_app_node_db_0">
        <rect></rect><text>${row("writes")}</text>
      </g></g>
      <g class="edgeLabel"><g class="label" data-id="L_node_db_node_app_0"></g></g>
    </svg>`;
  return document.querySelector("svg")!;
}

describe("extractLayout", () => {
  it("reads groups, parts, connections and labels off a Mermaid render", () => {
    const layout = extractLayout(renderSvg());
    expect(layout.viewBox).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    expect(layout.groups).toEqual([
      { id: "group_core", label: "Core", x: 0, y: 0, w: 300, h: 200 },
    ]);
    const [app, db] = layout.nodes;
    expect(app).toMatchObject({
      id: "node_app",
      // Without the source, a wrapped name reads as name + description.
      title: "Request handling and",
      // No file in the label: the link names it.
      file: "app.py",
      href: "https://github.com/o/r/blob/main/src/app.py",
      tone: "toneBlue",
      shape: "rect",
      x: 20,
      y: 30,
      w: 120,
      h: 60,
    });
    expect(db).toMatchObject({
      id: "node_db",
      title: "Store",
      file: "db.sql",
      href: null,
      tone: "toneAmber",
      shape: "database",
    });
    expect(layout.edges).toEqual([
      {
        id: "L_node_app_node_db_0",
        from: "node_app",
        to: "node_db",
        d: "M80,90L80,107L240,107L240,120",
        dashed: true,
      },
    ]);
    // Labels with no text are skipped.
    expect(layout.labels).toEqual([
      {
        id: "L_node_app_node_db_0",
        text: "writes",
        x: 140,
        y: 98,
        w: 50,
        h: 18,
      },
    ]);
  });

  it("takes names and descriptions from the source when given", () => {
    const layout = extractLayout(renderSvg(), {
      source: [
        "flowchart TD",
        '  node_app["Request handling and routing<br/>serves HTTP"]',
        '  node_db[("Store<br/>[db.sql]")]',
      ].join("\n"),
    });
    expect(layout.nodes[0]).toMatchObject({
      title: "Request handling and routing",
      detail: "serves HTTP",
    });
  });
});
