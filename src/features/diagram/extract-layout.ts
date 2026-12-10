import {
  edgeEndpoints,
  fileFromHref,
  groupIdFromElementId,
  mermaidNodeLabels,
  nodeIdFromElementId,
  roundLayout,
  shapeFromTag,
  splitNodeLines,
  toneFromClasses,
  type CarvedLayout,
  type Point,
  pathCorners,
  polylinePath,
} from "./carved-layout";

/**
 * Reads a GitDiagram diagram's layout off its Mermaid render: groups, parts,
 * connections and their labels, in the diagram's own coordinates, ready for
 * the carved renderer (src/components/e6/carved-diagram.tsx).
 *
 * The SVG must be in the document and laid out (a hidden render target is
 * fine; `display: none` is not), because positions come from the browser's
 * own geometry. Pass the Mermaid source too when you have it: it tells a
 * part's name from its description exactly, where rendered text cannot.
 */
export function extractLayout(
  svg: SVGSVGElement,
  options: { source?: string } = {},
): CarvedLayout {
  const toDiagram = svg.getScreenCTM()?.inverse();
  if (!toDiagram) throw new Error("The diagram is not laid out yet.");
  const sourceLabels = options.source
    ? mermaidNodeLabels(options.source)
    : new Map<string, string[]>();

  const box = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const a = new DOMPoint(rect.left, rect.top).matrixTransform(toDiagram);
    const b = new DOMPoint(rect.right, rect.bottom).matrixTransform(toDiagram);
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  };
  const lines = (element: Element): string[] => {
    const rows = [...element.querySelectorAll("tspan.text-outer-tspan")];
    const source = rows.length ? rows : [...element.querySelectorAll("text")];
    return source
      .map((row) => (row.textContent ?? "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
  };

  const groups: CarvedLayout["groups"] = [
    ...svg.querySelectorAll("g.cluster"),
  ].map((group) => ({
    id: groupIdFromElementId(group.id),
    label: lines(group.querySelector(".cluster-label") ?? group).join(" "),
    ...box(group.querySelector(":scope > rect") ?? group),
  }));

  const nodes: CarvedLayout["nodes"] = [...svg.querySelectorAll("g.node")].map(
    (node) => {
      const id = nodeIdFromElementId(node.id);
      const shape = node.querySelector(
        ":scope > rect, :scope > circle, :scope > polygon, :scope > path, :scope > g > path",
      );
      const link = node.closest("a");
      const href =
        link?.getAttribute("href") ?? link?.getAttribute("xlink:href") ?? null;
      const { title, detail, file } = splitNodeLines(
        sourceLabels.get(id) ?? lines(node),
      );
      return {
        id,
        title,
        detail,
        // The label names the file only when it is short; the link always
        // knows it.
        file: file ?? fileFromHref(href),
        href,
        tone: toneFromClasses(node.classList),
        shape: shapeFromTag(shape?.tagName),
        ...box(shape ?? node),
      };
    },
  );

  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges: CarvedLayout["edges"] = [];
  for (const path of svg.querySelectorAll<SVGPathElement>(
    "path.flowchart-link",
  )) {
    const id = path.getAttribute("data-id") || path.id;
    const ends = edgeEndpoints(id, nodeIds);
    if (!ends) continue;
    // Into diagram coordinates, in case the path sits under a transform.
    const toRoot = toDiagram.multiply(path.getScreenCTM() ?? new DOMMatrix());
    const points = pathCorners(path.getAttribute("d") ?? "").map(
      ([x, y]): Point => {
        const p = new DOMPoint(x, y).matrixTransform(toRoot);
        return [p.x, p.y];
      },
    );
    if (points.length < 2) continue;
    const classes = path.getAttribute("class") ?? "";
    edges.push({
      id,
      ...ends,
      d: polylinePath(points),
      dashed: /dotted|dashed/.test(classes),
    });
  }

  const labels: CarvedLayout["labels"] = [];
  for (const label of svg.querySelectorAll("g.edgeLabel")) {
    const text = lines(label).join(" ");
    const id = label.querySelector("[data-id]")?.getAttribute("data-id");
    if (!text || !id) continue;
    labels.push({ id, text, ...box(label) });
  }

  const viewBox = svg.viewBox.baseVal;
  return roundLayout({
    viewBox: {
      x: viewBox.x,
      y: viewBox.y,
      w: viewBox.width,
      h: viewBox.height,
    },
    groups,
    nodes,
    edges,
    labels,
  });
}
