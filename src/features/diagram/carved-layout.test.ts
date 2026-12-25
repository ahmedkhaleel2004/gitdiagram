// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  decodeLabelText,
  edgeEndpoints,
  fileFromHref,
  groupIdFromElementId,
  mermaidNodeLabels,
  nodeIdFromElementId,
  pathCorners,
  polylinePath,
  roundLayout,
  shapeFromTag,
  splitNodeLines,
  toneFromClasses,
  type CarvedLayout,
} from "./carved-layout";

describe("carved layout helpers", () => {
  it("reads node and group ids off Mermaid's element ids", () => {
    expect(nodeIdFromElementId("gitdiagram-x1-flowchart-node_api_v2-12")).toBe(
      "node_api_v2",
    );
    expect(groupIdFromElementId("gitdiagram-x1-group_core")).toBe("group_core");
  });

  it("splits an edge id into its two ends, underscores and all", () => {
    const nodes = new Set(["node_http_client", "node_app", "node_app_state"]);
    expect(edgeEndpoints("L_node_http_client_node_app_0", nodes)).toEqual({
      from: "node_http_client",
      to: "node_app",
    });
    expect(edgeEndpoints("L_node_app_node_app_state_3", nodes)).toEqual({
      from: "node_app",
      to: "node_app_state",
    });
    expect(edgeEndpoints("L_node_x_node_y_0", nodes)).toBeNull();
  });

  it("names the file a GitHub link opens, never inventing one", () => {
    expect(
      fileFromHref(
        "https://github.com/pallets/flask/blob/main/src/flask/sansio/app.py",
      ),
    ).toBe("app.py");
    expect(
      fileFromHref(
        "https://github.com/fastapi/fastapi/tree/master/fastapi/middleware",
      ),
    ).toBe("middleware/");
    expect(
      fileFromHref("https://github.com/o/r/blob/main/docs/My%20Notes.md"),
    ).toBe("My Notes.md");
    expect(fileFromHref("https://github.com/o/r")).toBeNull();
    expect(fileFromHref("https://example.com/o/r/blob/main/a.ts")).toBeNull();
    expect(fileFromHref(null)).toBeNull();
    expect(fileFromHref("not a url")).toBeNull();
  });

  it("decodes the compiler's and Mermaid's escapes once", () => {
    expect(decodeLabelText("Auth &amp; sessions")).toBe("Auth & sessions");
    expect(decodeLabelText("C&#35; client")).toBe("C# client");
    expect(decodeLabelText("say #quot;hi#quot;")).toBe('say "hi"');
    // A decoded "#" never starts another code.
    expect(decodeLabelText("&#35;12;")).toBe("#12;");
  });

  it("takes each node's label lines from the Mermaid source", () => {
    const source = [
      "flowchart TD",
      'subgraph group_core["Core"]',
      '  node_client(("HTTP Client<br/>external actor"))',
      '  node_app["Flask App<br/>[app.py]"]',
      '  node_db[("Store &amp; cache")]',
      '  node_hex{{"Planner"}}',
      "end",
      'node_client -->|"sends"| node_app',
    ].join("\n");
    const labels = mermaidNodeLabels(source);
    expect(labels.get("node_client")).toEqual([
      "HTTP Client",
      "external actor",
    ]);
    expect(labels.get("node_app")).toEqual(["Flask App", "[app.py]"]);
    expect(labels.get("node_db")).toEqual(["Store & cache"]);
    expect(labels.get("node_hex")).toEqual(["Planner"]);
  });

  it("tells a part's name, description and file apart", () => {
    expect(splitNodeLines(["Route dispatch", "[routing.py]"])).toEqual({
      title: "Route dispatch",
      detail: null,
      file: "routing.py",
    });
    expect(
      splitNodeLines(["Browser bootstrap", "Solid entry", "[index.ts]"]),
    ).toEqual({
      title: "Browser bootstrap",
      detail: "Solid entry",
      file: "index.ts",
    });
    expect(splitNodeLines(["Werkzeug", "external dependency"])).toEqual({
      title: "Werkzeug",
      detail: "external dependency",
      file: null,
    });
  });

  it("maps Mermaid's tone classes and shapes", () => {
    expect(toneFromClasses(["node", "clickable", "toneRose"])).toBe("toneRose");
    expect(toneFromClasses(["node"])).toBe("toneNeutral");
    expect(shapeFromTag("circle")).toBe("circle");
    expect(shapeFromTag("PATH")).toBe("database");
    expect(shapeFromTag("polygon")).toBe("hexagon");
    expect(shapeFromTag(undefined)).toBe("rect");
  });

  it("reduces a Mermaid route to the corners where it turns", () => {
    // Rounded bends (Q), a line jump (A) and a straight run.
    const d =
      "M10,0L10,20Q10,27 17,27L40,27A6,6 0 0 0 52,27L90,27Q97,27 97,34L97,60";
    expect(pathCorners(d)).toEqual([
      [10, 0],
      [10, 27],
      [97, 27],
      [97, 60],
    ]);
    expect(pathCorners("M0,0 H30 V40")).toEqual([
      [0, 0],
      [30, 0],
      [30, 40],
    ]);
    expect(
      polylinePath([
        [1.234, 2],
        [3, 4.56],
      ]),
    ).toBe("M1.2,2L3,4.6");
  });

  it("rounds a layout to one decimal and simplifies its routes", () => {
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 100.123, h: 50.987 },
      groups: [],
      nodes: [],
      edges: [{ id: "e", from: "a", to: "b", d: "M0,0L0,10L0,20.04L5,20.04" }],
      labels: [],
    };
    const rounded = roundLayout(layout);
    expect(rounded.viewBox).toEqual({ x: 0, y: 0, w: 100.1, h: 51 });
    expect(rounded.edges[0]!.d).toBe("M0,0L0,20L5,20");
  });
});
