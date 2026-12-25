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

  it("shows the longer explanation in the HTML, in place of the overview", () => {
    const shown = page(walkthroughFixture);
    expect(
      [...shown.querySelectorAll("h3")].map((heading) => heading.textContent),
    ).toEqual([
      "From a call to a result",
      "What each part does",
      "Where to start reading",
    ]);
    expect(shown.textContent).toContain("One server owns a queue.");
    expect(shown.textContent).not.toContain("The old overview");
    expect(shown.textContent).not.toContain("Main entry points");
    expect(shown.querySelectorAll("ol")).toHaveLength(2);
  });

  it("starts with the path when no opening passed the checks", () => {
    const shown = page({ ...walkthroughFixture, opening: "" });
    expect(shown.querySelectorAll("p")).toHaveLength(1);
    const [flow, parts] = [...shown.querySelectorAll("h3")];
    expect(flow?.parentElement?.className).toBe("");
    expect(parts?.parentElement?.className).not.toBe("");
  });

  it("links every claim to its line at the commit it was written from", () => {
    const links = [...page(walkthroughFixture).querySelectorAll("li a")];
    expect(links).toHaveLength(4);
    expect(links[0]?.getAttribute("href")).toBe(
      "https://github.com/acme/demo/blob/0123456789abcdef0123456789abcdef01234567/src/a%20b/main.ts#L12",
    );
  });
});
