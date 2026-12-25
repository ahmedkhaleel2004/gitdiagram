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
  const own = "https://github.com/acme/demo/blob/main/api.ts";

  it.each([
    "https://github.com/attacker/repo",
    "https://github.com/acme/demo/blob/main/%2e%2e/%2e%2e/%2e%2e/%2e%2e/attacker/repo",
    "https://github.com.evil.example/acme/demo/blob/main/api.ts",
    "http://github.com/acme/demo/blob/main/api.ts",
    "javascript:alert(1)",
    "java%73cript:alert(1)",
    'https://github.com/"><script>alert(1)</script>',
    // As layouts were stored when the link had escapes Mermaid decoded.
    null,
  ])("uses the part's own click line, never the layout's link: %s", (href) => {
    const other = layout() as { nodes: { href: string | null }[] };
    other.nodes[0]!.href = href;
    // A part without a click line has no link, whatever the layout says.
    other.nodes[1]!.href = href;
    const { nodes } = checkLayout(other, chart).layout!;
    expect(nodes.map((node) => node.href)).toEqual([own, null]);
  });

  it("gives a part no link another part's click line has", () => {
    const db = layout();
    db.nodes[1]!.href = own;
    expect(checkLayout(db, chart).layout!.nodes[1]!.href).toBeNull();
  });

  it("takes no link from a click line that isn't a plain GitHub one", () => {
    for (const line of [
      'click api "https://evil.example/api.ts"',
      'click api "https://github.com.evil.example/api.ts"',
      'click api "https://github.com@evil.example/api.ts"',
      'click api "http://github.com/acme/demo"',
      'click api "javascript:alert(1)"',
      'click api "https://github.com/acme/demo" "x" _self',
      'click api href "https://github.com/acme/demo"',
      "click api call alert()",
    ]) {
      const bad = chart.replace(/ {2}click api .*/, `  ${line}`);
      expect(bad).toContain(line);
      expect(checkLayout(layout(), bad).layout!.nodes[0]!.href).toBeNull();
    }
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
