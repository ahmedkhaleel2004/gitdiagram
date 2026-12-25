import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { DiagramGraph } from "~/features/diagram/graph";
import { checkLayout } from "~/features/diagram/layout-check";
import { sanitizeMermaidSourceForRender } from "~/features/diagram/mermaid-security";
import {
  buildFileTreeLookup,
  compileDiagramGraph,
  validateDiagramGraph,
} from "~/server/generate/graph";

/*
 * A part's link from its repository path to the key a visitor clicks:
 * validated, compiled, sanitized, read by Mermaid (which decodes a link's
 * escapes before it draws it) and checked as a stored layout.
 */

const REPOSITORY = "https://github.com/acme/demo/blob/main/";

/** The links as Mermaid gives them to its drawing, by part. */
let mermaidLinks: (source: string) => Promise<Map<string, string>>;

beforeAll(async () => {
  // Mermaid imports DOMPurify, which binds to `window` as it loads.
  const { window } = new JSDOM("<!doctype html>");
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, securityLevel: "antiscript" });
  mermaidLinks = async (source) => {
    const { db } = await mermaid.mermaidAPI.getDiagramFromText(source);
    const vertices = (
      db as unknown as { getVertices(): Map<string, { link?: string }> }
    ).getVertices();
    return new Map(
      [...vertices].map(([id, { link }]) => [id, link ?? ""] as const),
    );
  };
  return () => vi.unstubAllGlobals();
});

/** What each path's part links to in the drawing, and what Mermaid gave. */
async function linksFor(paths: string[]) {
  const graph: DiagramGraph = {
    groups: [],
    nodes: paths.map((path, index) => ({
      id: `part_${index}`,
      label: `Part ${index}`,
      type: "service",
      description: null,
      groupId: null,
      path,
      shape: null,
    })),
    edges: [],
  };
  expect(
    validateDiagramGraph(graph, buildFileTreeLookup(paths.join("\n"))).issues,
  ).toEqual([]);
  const chart = sanitizeMermaidSourceForRender(
    compileDiagramGraph({
      graph,
      username: "acme",
      repo: "demo",
      branch: "main",
      pathTypes: new Map(paths.map((path) => [path, "blob"])),
    }),
  );
  const drawn = await mermaidLinks(chart);
  const { layout } = checkLayout(
    {
      viewBox: { x: 0, y: 0, w: 400, h: 300 },
      groups: [],
      nodes: graph.nodes.map(({ id, label }) => ({
        id: `node_${id}`,
        title: label,
        detail: null,
        file: null,
        href: drawn.get(`node_${id}`),
        tone: "toneTeal",
        shape: "rect",
        x: 0,
        y: 0,
        w: 100,
        h: 40,
      })),
      edges: [],
      labels: [],
    },
    chart,
  );
  return paths.map((path, index) => ({
    path,
    drawn: drawn.get(`node_part_${index}`),
    href: layout!.nodes[index]!.href,
  }));
}

/** The repository path a GitHub link opens. */
const opens = (href: string | null) => {
  if (!href?.startsWith(REPOSITORY)) return null;
  const { search, hash } = new URL(href);
  return search || hash
    ? null
    : decodeURIComponent(href.slice(REPOSITORY.length));
};

describe("a part's link, from its path to its key", () => {
  it.each([
    "src/app/[username]/[repo]/page.tsx",
    "src/app/[...slug]/page.tsx",
    "src/app/[[...slug]]/page.tsx",
    "src/app/(marketing)/page.tsx",
    "src/app/@modal/(.)photo/[id]/page.tsx",
    "c++/a+b.cpp",
    "docs/my file.md",
    "docs/100%.md",
    "docs/a%20b.md",
    "docs/%5Bx%5D.md",
    "c#/main.cs",
    "docs/what?.md",
    "docs/a&b=c;d,e.md",
    "docs/é世.md",
    "docs/it's!~*^|{x}.md",
    "docs/a\\nb.md",
  ])("opens the very file: %s", async (path) => {
    const [part] = await linksFor([path]);
    expect(opens(part!.href)).toBe(path);
  });

  it.each([
    'docs/"onmouseover="alert(1).md',
    'docs/"><img src=x onerror=alert(1)>.md',
    "docs/%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E.md",
    "javascript:alert(1).md",
    "javascript%3Aalert(1).md",
    "docs/&#106;avascript&#58;alert(1).md",
    'docs/x"\rclick node_part_0 "https://github.com/other/repo',
    "https://evil.example/x.md",
    "%2e%2e/%2e%2e/%2e%2e/%2e%2e/other/repo/x.md",
    "%252e%252e/%252e%252e/%252e%252e/%252e%252e/other/repo/x.md",
  ])(
    "keeps a path that reads as markup or an address as a path: %s",
    async (path) => {
      const [part] = await linksFor([path]);
      expect(opens(part!.href)).toBe(path);
      expect(part!.href).not.toMatch(/["'<>\s\\]/);
      expect(new URL(part!.href!).href).toBe(part!.href);
    },
  );
});
