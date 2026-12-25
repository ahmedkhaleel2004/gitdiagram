import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { REPORT, REPORT_DATASET } from "~/features/architecture-report/content";
import { GET as markdown } from "../open-source-architecture-2026.md/route";
import ArchitectureReportPage, { metadata } from "./page";

afterEach(cleanup);

describe("/open-source-architecture-2026", () => {
  it("has a canonical URL, a short title and its own social image", () => {
    expect(metadata.alternates?.canonical).toBe(
      "/open-source-architecture-2026",
    );
    expect(String(metadata.title).length).toBeLessThanOrEqual(60);
    expect(JSON.stringify(metadata.openGraph)).toContain(
      "/open-source-architecture-2026/opengraph-image",
    );
  });

  it("names the page as the one to index in its Markdown twin", () => {
    const { headers } = markdown();
    expect(headers.get("content-type")).toContain("text/markdown");
    expect(headers.get("link")).toBe(
      '<https://gitdiagram.com/open-source-architecture-2026>; rel="canonical"',
    );
  });

  it("links examples to their diagram pages and offers the dataset", () => {
    const { container } = render(<ArchitectureReportPage />);
    expect(container.querySelector("h1")?.textContent).toMatch(/most-starred/i);
    const top = REPORT.topTen[0]!;
    expect(
      Array.from(container.querySelectorAll("a"))
        .find((a) => a.textContent === top.repository)
        ?.getAttribute("href"),
    ).toBe(top.url.replace("https://gitdiagram.com", ""));
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toContain(REPORT_DATASET.csv);
    expect(hrefs).toContain(REPORT_DATASET.json);
    // Example links stay on gitdiagram.com repository pages.
    for (const href of hrefs) {
      expect(href).toMatch(/^(\/|https:\/\/(github\.com|creativecommons))/);
    }
  });
});
