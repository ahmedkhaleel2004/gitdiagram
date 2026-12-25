import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DiagramReadout } from "~/features/diagram/readout";
import { walkthroughFixture } from "~/features/diagram/walkthrough.fixture";
import { RepositoryReadout } from "./repository-readout";

const readout: DiagramReadout = {
  explanation: "The old overview of the repository.",
  entryPoints: [{ label: "Main", path: "src/main.ts", href: "https://x.test" }],
  groups: [],
  connections: [],
  componentCount: 0,
  lastSuccessfulAt: null,
};
const page = (walkthrough?: typeof walkthroughFixture | null) => {
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(
    <RepositoryReadout
      owner="acme"
      repo="demo"
      readout={readout}
      markdownPath="/acme/demo.md"
      walkthrough={walkthrough}
    />,
  );
  return holder;
};

describe("RepositoryReadout", () => {
  it("is what it was without a longer explanation", () => {
    expect(page(null).innerHTML).toBe(page().innerHTML);
    expect(page().textContent).toContain("The old overview");
    expect(page().textContent).toContain("Main entry points");
  });

  it("follows the overview with the path and where to start reading", () => {
    const shown = page(walkthroughFixture);
    expect(
      [...shown.querySelectorAll("h3")].map((heading) => heading.textContent),
    ).toEqual(["From a call to a result", "Where to start reading"]);
    const text = shown.textContent ?? "";
    // What the project is comes first, as on every other page.
    expect(text.indexOf("The old overview")).toBeGreaterThan(-1);
    expect(text.indexOf("The old overview")).toBeLessThan(
      text.indexOf("From a call to a result"),
    );
    expect(text).not.toContain("Main entry points");
    // Stored, not shown: the overview and the components list say it.
    expect(text).not.toContain("One server owns a queue.");
    expect(text).not.toContain("Holds the jobs in order.");
  });

  it("keeps the entry points when there is no reading order", () => {
    const shown = page({ ...walkthroughFixture, start: [] });
    expect(shown.textContent).toContain("From a call to a result");
    expect(shown.textContent).toContain("Main entry points");
  });

  it("links every claim to its line at the commit it was written from", () => {
    const links = [...page(walkthroughFixture).querySelectorAll("li a")];
    expect(links).toHaveLength(3);
    expect(links[0]?.getAttribute("href")).toBe(
      "https://github.com/acme/demo/blob/0123456789abcdef0123456789abcdef01234567/src/a%20b/main.ts#L12",
    );
  });
});
