import {
  mermaidNodeLabels,
  toneFromClasses,
  type CarvedLayout,
  type CarvedShape,
  type CarvedTone,
} from "./carved-layout";

/*
 * Checks a layout that did not come from this browser's own Mermaid render:
 * one laid out on the server (src/server/diagram-layout/) or kept in this
 * browser's storage (layout-cache.ts). The viewer draws a layout's text as
 * text and its links as keys, so what matters is that it is the shape the
 * viewer expects, of a sane size, with GitHub links only, and that it is the
 * layout of the diagram on the page: the same parts, by id.
 */

/** Only https://github.com links: the rule enforceSafeMermaidLinks applies. */
function isGitHubLink(href: string | null | undefined): boolean {
  if (!href) return false;
  try {
    const url = new URL(href);
    return url.protocol === "https:" && url.hostname === "github.com";
  } catch {
    return false;
  }
}

/** The layout with any link that is not GitHub's dropped from its keys. */
export function withGitHubLinksOnly(layout: CarvedLayout): CarvedLayout {
  return {
    ...layout,
    nodes: layout.nodes.map((node) =>
      isGitHubLink(node.href) ? node : { ...node, href: null },
    ),
  };
}

// A diagram's own click lines (the form sanitizeMermaidSourceForRender lets
// through): the only links a drawing of it may carry. Kept here, not in
// mermaid-security.ts, whose code is part of the layout version.
const CLICK_LINE =
  /^\s*click\s+([a-z_][a-z0-9_-]*)\s+"(https:\/\/github\.com\/[^"\s]+)"\s*$/iu;

/** Each part's link from the diagram's click lines, as the URL parser writes it. */
function mermaidClickLinks(source: string): Map<string, string> {
  const links = new Map<string, string>();
  for (const line of source.split("\n")) {
    const match = CLICK_LINE.exec(line);
    if (!match) continue;
    try {
      links.set(match[1]!, new URL(match[2]!).href);
    } catch {
      // Not a URL: no link.
    }
  }
  return links;
}

/**
 * The layout with each part linked where the diagram's own click line sends
 * it, or nowhere. The link a layout carries is never used: Mermaid decodes a
 * link's escapes before drawing it ("%5Bid%5D" as "[id]", "%23" as "#"), so
 * the one read off its drawing can open another page.
 */
export function withDiagramLinks(
  layout: CarvedLayout,
  chart: string,
): CarvedLayout {
  const links = mermaidClickLinks(chart);
  return {
    ...layout,
    nodes: layout.nodes.map((node) => ({
      ...node,
      href: links.get(node.id) ?? null,
    })),
  };
}

const SHAPES = new Set<CarvedShape>(["rect", "circle", "database", "hexagon"]);

// Far past anything the generator writes (it caps a diagram's parts and
// connections well below these), small enough that a broken file can
// never make the viewer do unbounded work.
const MAX_ITEMS = 2000;
const MAX_TEXT = 2000;
const MAX_COORDINATE = 1e6;
// An SVG path of absolute moves and lines, as polylinePath writes it; each
// number short enough to stay finite and within MAX_COORDINATE.
const PATH = /^(?:[ML]-?\d{1,7}(?:\.\d{1,8})?,-?\d{1,7}(?:\.\d{1,8})?)+$/;

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = MAX_TEXT): value is string =>
  typeof value === "string" && value.length <= max;
const isTextOrNull = (value: unknown) => value === null || isText(value);
const isNumber = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  Math.abs(value) <= MAX_COORDINATE;
const isBox = (value: Record_) =>
  isNumber(value.x) &&
  isNumber(value.y) &&
  isNumber(value.w) &&
  isNumber(value.h) &&
  value.w >= 0 &&
  value.h >= 0;
const isList = (value: unknown): value is unknown[] =>
  Array.isArray(value) && value.length <= MAX_ITEMS;

/**
 * Why `value` is not a layout the viewer can draw, or null when it is.
 * Every field is checked, extra fields are not allowed through (the result
 * of checkLayout is rebuilt from the checked fields only).
 */
function layoutProblem(value: unknown): string | null {
  if (!isRecord(value)) return "not an object";
  const { viewBox, groups, nodes, edges, labels } = value;
  if (!isRecord(viewBox) || !isBox(viewBox)) return "bad viewBox";
  if (!isList(groups) || !isList(nodes) || !isList(edges) || !isList(labels))
    return "bad lists";
  if (!nodes.length) return "no parts";
  for (const group of groups)
    if (
      !isRecord(group) ||
      !isBox(group) ||
      !isText(group.id, 200) ||
      !isText(group.label)
    )
      return "bad group";
  for (const node of nodes)
    if (
      !isRecord(node) ||
      !isBox(node) ||
      !isText(node.id, 200) ||
      !isText(node.title) ||
      !isTextOrNull(node.detail) ||
      !isTextOrNull(node.file) ||
      !isTextOrNull(node.href) ||
      // An unknown tone comes back as the neutral one.
      toneFromClasses([node.tone as string]) !== node.tone ||
      !SHAPES.has(node.shape as CarvedShape)
    )
      return "bad part";
  for (const edge of edges)
    if (
      !isRecord(edge) ||
      !isText(edge.id, 400) ||
      !isText(edge.from, 200) ||
      !isText(edge.to, 200) ||
      !isText(edge.d, 20_000) ||
      !PATH.test(edge.d) ||
      !(edge.dashed === undefined || typeof edge.dashed === "boolean")
    )
      return "bad connection";
  for (const label of labels)
    if (
      !isRecord(label) ||
      !isBox(label) ||
      !isText(label.id, 400) ||
      !isText(label.text)
    )
      return "bad label";
  return null;
}

const box = (value: Record_) => ({
  x: value.x as number,
  y: value.y as number,
  w: value.w as number,
  h: value.h as number,
});

export type LayoutCheck =
  | { layout: CarvedLayout; problem?: undefined }
  | { layout?: undefined; problem: string };

/**
 * `value` as a layout of `chart` (its Mermaid source), rebuilt from the
 * checked fields with the diagram's own links, or the reason it is not one.
 */
export function checkLayout(value: unknown, chart: string): LayoutCheck {
  const problem = layoutProblem(value);
  if (problem) return { problem };
  const raw = value as {
    viewBox: Record_;
    groups: Record_[];
    nodes: Record_[];
    edges: Record_[];
    labels: Record_[];
  };
  const layout: CarvedLayout = withGitHubLinksOnly({
    viewBox: box(raw.viewBox),
    groups: raw.groups.map((group) => ({
      id: group.id as string,
      label: group.label as string,
      ...box(group),
    })),
    nodes: raw.nodes.map((node) => ({
      id: node.id as string,
      title: node.title as string,
      detail: node.detail as string | null,
      file: node.file as string | null,
      href: node.href as string | null,
      tone: node.tone as CarvedTone,
      shape: node.shape as CarvedShape,
      ...box(node),
    })),
    edges: raw.edges.map((edge) => ({
      id: edge.id as string,
      from: edge.from as string,
      to: edge.to as string,
      d: edge.d as string,
      ...(edge.dashed === undefined ? {} : { dashed: edge.dashed as boolean }),
    })),
    labels: raw.labels.map((label) => ({
      id: label.id as string,
      text: label.text as string,
      ...box(label),
    })),
  });
  // The same parts as the diagram on the page, by id: a layout of another
  // diagram (or of another version of this one) never fits.
  const expected = mermaidNodeLabels(chart);
  const ids = new Set(layout.nodes.map((node) => node.id));
  if (ids.size !== layout.nodes.length) return { problem: "repeated part" };
  for (const id of expected.keys())
    if (!ids.has(id)) return { problem: "other parts" };
  for (const edge of layout.edges)
    if (!ids.has(edge.from) || !ids.has(edge.to))
      return { problem: "connection to an unknown part" };
  // No part the diagram doesn't name: every id is a word of its source.
  const words = new Set(chart.match(/[A-Za-z][\w-]*/g) ?? []);
  for (const id of ids) if (!words.has(id)) return { problem: "extra parts" };
  return { layout: withDiagramLinks(layout, chart) };
}
