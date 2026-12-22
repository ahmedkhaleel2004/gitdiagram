import { describe, expect, it } from "vitest";
import { chooseEdges, type FileLinks, type WrittenEdge } from "./edge-choice";

const link = (target: string, name?: string, weight = 3, strength = 4) => ({
  target,
  name,
  isCalled: Boolean(name),
  weight: name ? weight : -2,
  strength: name ? strength : 0,
});
const links: FileLinks = new Map([
  ["app.ts", [link("auth.ts", "checkUser"), link("db/store.ts", "saveOrder")]],
  ["auth.ts", [link("db/store.ts")]],
  ["db/store.ts", []],
  ["mail.ts", []],
  ["worker.py", []],
]);
const node = (id: string) => ({ id, paths: id.startsWith("x") ? [] : [id] });
const edge = (from: string, to: string, dashed = false): WrittenEdge => ({
  from,
  to,
  label: "calls",
  dashed,
});
const drawn = (
  nodes: string[],
  edges: WrittenEdge[],
  options: { links?: FileLinks; projects?: string[] } = {},
) =>
  chooseEdges({
    nodes: nodes.map(node),
    edges,
    links: options.links ?? links,
    projects: options.projects ?? [""],
  }).map(
    (e) =>
      `${e.from} ${e.dashed ? "~" : ">"} ${e.to}: ${e.label} | ${e.evidencePath}`,
  );

describe("the arrows a diagram keeps", () => {
  it("cites the file that shows an arrow, also inside a folder", () => {
    expect(
      drawn(
        ["x1", "app.ts", "db"],
        [edge("x1", "app.ts"), edge("app.ts", "db", true)],
      ),
    ).toEqual([
      "x1 > app.ts: calls | app.ts",
      // The model was not sure; the code is.
      "app.ts > db: calls | app.ts",
    ]);
  });

  it("drops a backwards arrow, and dashes one way to a part no code leads to", () => {
    expect(
      drawn(
        ["app.ts", "auth.ts", "db/store.ts", "mail.ts"],
        [
          edge("app.ts", "auth.ts"),
          edge("app.ts", "db/store.ts"),
          edge("auth.ts", "app.ts"),
          edge("app.ts", "mail.ts"),
          edge("auth.ts", "mail.ts"),
        ],
      ),
    ).toEqual([
      "app.ts > auth.ts: calls | app.ts",
      "app.ts > db/store.ts: calls | app.ts",
      "auth.ts ~ mail.ts: calls | null",
    ]);
  });

  it("leaves parts in other languages to talk some other way", () => {
    expect(
      drawn(["app.ts", "worker.py"], [edge("app.ts", "worker.py")]),
    ).toEqual(["app.ts > worker.py: calls | null"]);
  });

  it("lets two programs that never import each other talk over the wire", () => {
    const apart: FileLinks = new Map([
      ["web/shop.ts", [link("web/cart.ts", "openCart")]],
      ["web/cart.ts", []],
      ["api/orders.ts", []],
    ]);
    const nodes = ["web/shop.ts", "web/cart.ts", "api/orders.ts"];
    const edges = [
      edge("web/shop.ts", "web/cart.ts"),
      edge("web/shop.ts", "api/orders.ts"),
    ];
    expect(
      drawn(nodes, edges, { links: apart, projects: ["web", "api"] }),
    ).toEqual([
      "web/shop.ts > web/cart.ts: calls | web/shop.ts",
      "web/shop.ts > api/orders.ts: calls | null",
    ]);
    // In one program an import would have shown it.
    expect(drawn(nodes, edges, { links: apart })[1]).toBe(
      "web/shop.ts ~ api/orders.ts: calls | null",
    );
  });

  it("draws one of two arrows between the same parts", () => {
    const both = (there: number, back: number): FileLinks =>
      new Map([
        ["loop.js", [link("work.js", "beginWork", 3, there)]],
        ["work.js", [link("loop.js", "scheduleUpdate", 3, back)]],
      ]);
    const edges = [
      edge("x1", "loop.js"),
      edge("loop.js", "work.js"),
      edge("work.js", "loop.js"),
    ];
    // The one the reader arrives by.
    expect(
      drawn(["x1", "loop.js", "work.js"], edges, { links: both(2, 5) }),
    ).toEqual([
      "x1 > loop.js: calls | loop.js",
      "loop.js > work.js: calls | loop.js",
    ]);
  });

  it("does not trust a folder's own link for a file with a node of its own", () => {
    const inside: FileLinks = new Map([
      ["core/a.ts", [link("core/b.ts", "runJob")]],
      ["core/b.ts", []],
      ["app.ts", [link("core/a.ts", "openCore")]],
    ]);
    expect(
      drawn(
        ["app.ts", "core", "core/b.ts"],
        [edge("app.ts", "core"), edge("core", "core/b.ts")],
        { links: inside },
      ),
    ).toEqual([
      "app.ts > core: calls | app.ts",
      "core > core/b.ts: calls | core/a.ts",
    ]);
  });

  it("joins a part left alone by a call the code shows", () => {
    expect(
      drawn(["app.ts", "auth.ts", "db/store.ts"], [edge("app.ts", "auth.ts")]),
    ).toEqual([
      "app.ts > auth.ts: calls | app.ts",
      "app.ts > db/store.ts: saves order | app.ts",
    ]);
  });

  it("leads to every part first when there is no room for every arrow", () => {
    // Twelve stages in a row; everything also uses the first four.
    const nodes = Array.from({ length: 12 }, (_, i) => `x${i}`);
    const edges = nodes.flatMap((from, i) => [
      ...nodes.slice(0, 4).map((to) => edge(from, to)),
      ...(nodes[i + 1] ? [edge(from, nodes[i + 1]!)] : []),
    ]);
    expect(edges.length).toBeGreaterThan(36);
    const stages: FileLinks = new Map(
      nodes.map((_, i) => [
        `s${i}.ts`,
        nodes.map((__, j) => link(`s${j}.ts`, "runStage")),
      ]),
    );
    const kept = chooseEdges({
      nodes: nodes.map((id, i) => ({ id, paths: [`s${i}.ts`] })),
      edges,
      links: stages,
      projects: [""],
    }).map(({ from, to }) => `${from} ${to}`);
    expect(kept.length).toBeLessThanOrEqual(28);
    for (let i = 3; i < 11; i++) expect(kept).toContain(`x${i} x${i + 1}`);
  });

  it("keeps a readable number of arrows, and one for every part", () => {
    const nodes = Array.from({ length: 34 }, (_, i) => `x${i}`);
    const kept = chooseEdges({
      nodes: nodes.map(node),
      edges: nodes.flatMap((from) =>
        nodes.slice(0, 6).map((to) => edge(from, to)),
      ),
      links,
      projects: [""],
    });
    expect(kept.length).toBeLessThanOrEqual(36);
    expect(new Set(kept.flatMap((e) => [e.from, e.to])).size).toBe(34);
  });

  it("ignores repeats, loops and parts that do not exist", () => {
    expect(
      drawn(
        ["x1", "app.ts"],
        [
          edge("x1", "app.ts"),
          edge("x1", "app.ts"),
          edge("app.ts", "app.ts"),
          edge("app.ts", "99"),
        ],
      ),
    ).toHaveLength(1);
  });
});
