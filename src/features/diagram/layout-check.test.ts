// @vitest-environment node
import { describe, expect, it } from "vitest";

import { checkLayout } from "./layout-check";

const chart = [
  "flowchart TD",
  '  api["API<br/>[api.ts]"]',
  '  db[("Database")]',
  "  api --> db",
  '  click api "https://github.com/acme/demo/blob/main/api.ts"',
].join("\n");

const layout = () => ({
  viewBox: { x: 0, y: 0, w: 400, h: 300 },
  groups: [{ id: "group_core", label: "Core", x: 0, y: 0, w: 400, h: 300 }],
  nodes: [
    {
      id: "api",
      title: "API",
      detail: null,
      file: "api.ts",
      href: "https://github.com/acme/demo/blob/main/api.ts",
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
  edges: [{ id: "L_api_db_0", from: "api", to: "db", d: "M60,50L60,200" }],
  labels: [{ id: "L_api_db_0", text: "reads", x: 40, y: 100, w: 40, h: 17 }],
});

describe("links and parts the diagram does not have", () => {
  it("drops a link that isn't the part's own click line", () => {
    const other = layout();
    other.nodes[0]!.href = "https://github.com/attacker/repo";
    expect(checkLayout(other, chart).layout!.nodes[0]!.href).toBeNull();
    const db = layout();
    db.nodes[1]!.href = "https://github.com/acme/demo/blob/main/api.ts";
    expect(checkLayout(db, chart).layout!.nodes[1]!.href).toBeNull();
    expect(checkLayout(layout(), chart).layout!.nodes[0]!.href).toBe(
      "https://github.com/acme/demo/blob/main/api.ts",
    );
  });

  it("refuses a part the diagram doesn't name, a negative size and an endless number", () => {
    const extra = layout();
    extra.nodes.push({ ...extra.nodes[1]!, id: "spoofed" });
    expect(checkLayout(extra, chart).problem).toBe("extra parts");
    const negative = layout();
    negative.nodes[0]!.w = -5;
    expect(checkLayout(negative, chart).layout).toBeUndefined();
    const endless = layout() as ReturnType<typeof layout> & {
      edges: { d: string }[];
    };
    endless.edges[0]!.d = `M${"9".repeat(400)},0L1,1`;
    expect(checkLayout(endless, chart).layout).toBeUndefined();
  });
});

describe("checkLayout", () => {
  it("passes a layout of the diagram through, field for field", () => {
    expect(checkLayout(layout(), chart)).toEqual({ layout: layout() });
  });

  it("drops fields it does not know", () => {
    const extra = { ...layout(), script: "alert(1)" };
    extra.nodes[0] = { ...extra.nodes[0]!, onclick: "alert(1)" } as never;
    const checked = checkLayout(extra, chart).layout!;
    expect(checked).not.toHaveProperty("script");
    expect(checked.nodes[0]).not.toHaveProperty("onclick");
  });

  it("keeps GitHub links only", () => {
    const bad = layout();
    bad.nodes[0]!.href = "javascript:alert(1)";
    expect(checkLayout(bad, chart).layout!.nodes[0]!.href).toBeNull();
    bad.nodes[0]!.href = "http://github.com/acme/demo";
    expect(checkLayout(bad, chart).layout!.nodes[0]!.href).toBeNull();
  });

  it("refuses a layout of another diagram", () => {
    const other = layout();
    other.nodes[1]!.id = "cache";
    other.edges[0]!.to = "cache";
    expect(checkLayout(other, chart).problem).toBe("other parts");
  });

  it("refuses what the viewer cannot draw", () => {
    const cases: Array<[string, (value: ReturnType<typeof layout>) => void]> = [
      [
        "bad part",
        (value) => ((value.nodes[0] as { tone: string }).tone = "red"),
      ],
      ["bad part", (value) => (value.nodes[0]!.x = Number.NaN)],
      [
        "bad part",
        (value) => ((value.nodes[0] as { title: unknown }).title = 7),
      ],
      ["bad connection", (value) => (value.edges[0]!.d = "M0,0 Z<script>")],
      [
        "bad label",
        (value) => ((value.labels[0] as { text: unknown }).text = null),
      ],
      ["no parts", (value) => (value.nodes.length = 0)],
      [
        "connection to an unknown part",
        (value) => (value.edges[0]!.from = "nowhere"),
      ],
    ];
    for (const [problem, spoil] of cases) {
      const value = layout();
      spoil(value);
      expect(checkLayout(value, chart).problem).toBe(problem);
    }
    expect(checkLayout(null, chart).problem).toBe("not an object");
    expect(checkLayout("layout", chart).problem).toBe("not an object");
  });
});
