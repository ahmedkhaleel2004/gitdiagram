// @vitest-environment node
import { describe, expect, it } from "vitest";

import { COMPARE_PAGES } from "~/features/compare/content";
import { SITUATION_PAGES } from "~/features/situations/content";

import { articleLayout } from "./layouts";

// The articles describe the stored diagrams they draw. When a diagram is
// regenerated and its layout refreshed, these catch text left behind.
describe("article layouts", () => {
  it("has a layout for every diagram an article draws", () => {
    const repos = [
      ...SITUATION_PAGES.map((page) => page.example.repo),
      ...COMPARE_PAGES.flatMap((page) =>
        page.sections.flatMap((section) =>
          section.diagram ? [section.diagram] : [],
        ),
      ),
      "fastapi/fastapi",
    ];
    for (const repo of repos) expect(articleLayout(repo), repo).not.toBeNull();
  });

  it.each(SITUATION_PAGES)(
    "$slug: the part count in its example matches the diagram",
    (page) => {
      const layout = articleLayout(page.example.repo)!;
      const text = [
        ...page.example.paragraphs,
        page.example.diagramCaption ?? "",
      ].join(" ");
      // A count taken from an earlier diagram says so with a date ("on
      // 2026-11-09 returned ..."); the caption then gives today's count.
      const counts = [...text.matchAll(/\b(\d+) parts\b/g)].map((match) =>
        Number(match[1]),
      );
      if (counts.length)
        expect(counts.at(-1), page.example.repo).toBe(layout.nodes.length);
    },
  );

  it("matches the Express facts on the comparison pages", () => {
    const layout = articleLayout("expressjs/express")!;
    for (const page of COMPARE_PAGES)
      for (const section of page.sections)
        for (const paragraph of section.paragraphs) {
          const match =
            /Express diagram\]\(\/expressjs\/express\) (?:is one picture: |has |names )(\d+) components/.exec(
              paragraph,
            );
          if (match) expect(Number(match[1])).toBe(layout.nodes.length);
        }
  });
});
