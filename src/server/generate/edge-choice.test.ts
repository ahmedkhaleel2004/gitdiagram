import { describe, expect, it } from "vitest";
import { chooseEdges, type FileLinks, type WrittenEdge } from "./edge-choice";

const link = (target: string, name?: string, weight = 3) => ({
  target,
  name,
  isCalled: Boolean(name),
  weight: name ? weight : -2,
});
const links: FileLinks = new Map([
  ["app.ts", [link("auth.ts", "checkUser"), link("db/store.ts", "saveOrder")]],
  ["auth.ts", [link("db/store.ts")]],
  ["db/store.ts", []],
  ["mail.ts", []],
  ["worker.py", []],
]);
const node = (id: string, path: string | null = id) => ({ id, path });
const edge = (from: string, to: string, dashed = false): WrittenEdge => ({
  from,
  to,
  label: "calls",
  dashed,
});
const drawn = (nodes: string[], edges: WrittenEdge[]) =>
  chooseEdges({
    nodes: nodes.map((id) => node(id, id.startsWith("x") ? null : id)),
    edges,
    links,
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

  it("drops a backwards or unbacked arrow, unless it is all a part has", () => {
    expect(
      drawn(
        ["app.ts", "auth.ts", "db/store.ts", "mail.ts"],
        [
          edge("app.ts", "auth.ts"),
          edge("app.ts", "db/store.ts"),
          edge("auth.ts", "app.ts"),
          edge("app.ts", "mail.ts"),
        ],
      ),
    ).toEqual([
      "app.ts > auth.ts: calls | app.ts",
      "app.ts > db/store.ts: calls | app.ts",
      "app.ts ~ mail.ts: calls | null",
    ]);
  });

  it("leaves parts in other languages to talk some other way", () => {
    expect(
      drawn(["app.ts", "worker.py"], [edge("app.ts", "worker.py")]),
    ).toEqual(["app.ts > worker.py: calls | null"]);
  });

  it("joins a part left alone by a call the code shows", () => {
    expect(
      drawn(["app.ts", "auth.ts", "db/store.ts"], [edge("app.ts", "auth.ts")]),
    ).toEqual([
      "app.ts > auth.ts: calls | app.ts",
      "app.ts > db/store.ts: saves order | app.ts",
    ]);
  });

  it("keeps a readable number of arrows, and one for every part", () => {
    const nodes = Array.from({ length: 34 }, (_, i) => `x${i}`);
    const pairs = nodes.flatMap((from) =>
      nodes.slice(0, 6).map((to) => edge(from, to)),
    );
    const kept = chooseEdges({
      nodes: nodes.map((id) => node(id, null)),
      edges: pairs,
      links,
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
